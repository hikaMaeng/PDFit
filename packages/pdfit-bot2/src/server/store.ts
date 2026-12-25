import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Bot2Context, Bot2Session, Bot2Start } from '../common/protocol/bot2/index.js';
import type { Bot2Media, Run, RunState, RunView } from './types.js';

export const RUN_TTL_MS = 60 * 60 * 1000;
const COMMAND_TTL_MS = 90_000;

type Row = { session_id: string; phase: Run['phase']; lease: string | null; state: RunState; expires_at: Date };
const runFrom = (row: Row): Run => ({ sessionId: row.session_id, phase: row.phase, lease: row.lease, state: row.state, expiresAt: row.expires_at });

export class Bot2Conflict extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

function markInterrupted(state: RunState, status: 'incomplete' | 'cancelled') {
  state.turn.status = status;
  delete state.turn.activity;
  if (!state.turn.answer) state.turn.answer = status === 'cancelled' ? '작업을 취소했습니다. 저장된 작업 결과를 확인해 주세요.' : '실행 연결이 끊겼습니다. 완료된 작업과 결과가 확인되지 않은 작업을 확인한 뒤 다시 요청할 수 있습니다.';
  state.turn.steps.forEach(step => {
    if (step.status === 'running') {
      step.status = 'unknown';
      step.message = 'Execution was interrupted; check the current state before retrying.';
    }
  });
}

function removeImageInputs(state: RunState) {
  for (const message of state.messages) if (Array.isArray(message.content)) {
    message.content = message.content.map(part => part.type === 'image_url' ? { type: 'text', text: '[Image attachment processed]' } : part);
  }
  state.pendingImages = [];
}

export class Bot2Store {
  private readonly ready: Promise<void>;

  constructor(private readonly pool: Pool) {
    this.ready = this.initialize();
    void this.ready.catch(() => undefined);
  }

  private async initialize(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS pdfit_bot2_sessions (
        id UUID PRIMARY KEY, title TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      ALTER TABLE pdfit_bot2_sessions ADD COLUMN IF NOT EXISTS book JSONB;
      CREATE TABLE IF NOT EXISTS pdfit_bot2_turns (
        id UUID PRIMARY KEY, session_id UUID NOT NULL REFERENCES pdfit_bot2_sessions(id) ON DELETE CASCADE,
        phase TEXT NOT NULL CHECK (phase IN ('processing', 'waiting', 'finished')),
        lease UUID, state JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS pdfit_bot2_turns_session ON pdfit_bot2_turns(session_id, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS pdfit_bot2_turns_active_session ON pdfit_bot2_turns(session_id) WHERE phase <> 'finished';
      CREATE TABLE IF NOT EXISTS pdfit_bot2_assets (
        id UUID PRIMARY KEY, turn_id UUID NOT NULL REFERENCES pdfit_bot2_turns(id) ON DELETE CASCADE,
        mime_type TEXT NOT NULL, bytes BYTEA NOT NULL
      );
    `);
  }

  private async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    await this.ready;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async expire(owner?: string, isLive?: (id: string) => boolean, knownLive: string[] = []): Promise<void> {
    await this.transaction(async client => {
      const { rows } = await client.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_bot2_turns
        WHERE phase <> 'finished' AND (expires_at <= now() OR ($1::text IS NOT NULL AND
          (state->>'owner' IS NULL OR (phase='processing' AND (state->>'owner' <> $1 OR ($2 AND NOT(id=ANY($3::uuid[])))))))) FOR UPDATE SKIP LOCKED`, [owner ?? null, !!isLive, knownLive]);
      for (const row of rows) {
        if (owner && row.state.owner === owner && row.phase === 'processing' && isLive?.(row.state.turn.id)) continue;
        markInterrupted(row.state, 'incomplete');
        row.state.pending = undefined;
        removeImageInputs(row.state);
        await client.query(`UPDATE pdfit_bot2_turns SET phase='finished',lease=NULL,state=$2 WHERE id=$1`, [row.state.turn.id, JSON.stringify(row.state)]);
        await client.query(`UPDATE pdfit_bot2_sessions SET updated_at=now() WHERE id=$1`, [row.session_id]);
      }
    });
  }

  async list(): Promise<Bot2Session[]> {
    await this.ready;
    const { rows } = await this.pool.query<{ id: string; title: string; updated_at: Date }>(
      `SELECT id,title,updated_at FROM pdfit_bot2_sessions ORDER BY updated_at DESC,id LIMIT 200`);
    return rows.map(row => ({ id: row.id, title: row.title, updatedAt: row.updated_at.toISOString(), turns: [] }));
  }

  /** The conversation to resume when the reader opens this book: the last one started on it. */
  async latestFor(book: NonNullable<Bot2Context['book']>): Promise<string | null> {
    await this.ready;
    const { rows } = await this.pool.query<{ id: string }>(`SELECT id FROM pdfit_bot2_sessions
      WHERE book->>'folder'=$1 AND book->>'filename'=$2 AND COALESCE(book->>'driveFileId','')=$3
      ORDER BY updated_at DESC,id LIMIT 1`, [book.folder, book.filename, book.driveFileId ?? '']);
    return rows[0]?.id ?? null;
  }

  /**
   * For the reading companion: the reader's latest questions in conversations started on this book, and the
   * ids of the comments Bot wrote there (a comments.create step carries the comment id).
   */
  async readerActivity(book: NonNullable<Bot2Context['book']>, limit: number) {
    await this.ready;
    const about = `s.book->>'folder'=$1 AND s.book->>'filename'=$2 AND COALESCE(s.book->>'driveFileId','')=$3
      AND COALESCE(t.state->'context'->'book'->>'filename',$2)=$2`;
    const values = [book.folder, book.filename, book.driveFileId ?? ''];
    const { rows: asked } = await this.pool.query<{ id: string; text: string; at: Date }>(`
      SELECT t.id, t.state->'turn'->>'question' AS text, t.created_at AS at
      FROM pdfit_bot2_sessions s JOIN pdfit_bot2_turns t ON t.session_id=s.id
      WHERE ${about} ORDER BY t.created_at DESC, t.id LIMIT $4`, [...values, limit]);
    const { rows: written } = await this.pool.query<{ id: string }>(`
      SELECT step->>'id' AS id FROM pdfit_bot2_sessions s JOIN pdfit_bot2_turns t ON t.session_id=s.id
      CROSS JOIN LATERAL jsonb_array_elements(t.state->'turn'->'steps') AS step
      WHERE ${about} AND step->>'action'='comments.create' ORDER BY t.created_at DESC LIMIT 200`, values);
    return {
      asked: asked.filter(row => row.text?.trim()).map(row => ({ key: 'asked:' + row.id, type: 'asked' as const, text: row.text.slice(0, 300), at: row.at.toISOString() })),
      botComments: written.map(row => row.id),
    };
  }

  async session(id: string): Promise<Bot2Session | null> {
    await this.ready;
    const { rows: sessions } = await this.pool.query<{ id: string; title: string; updated_at: Date }>(
      `SELECT id,title,updated_at FROM pdfit_bot2_sessions WHERE id=$1`, [id]);
    if (!sessions[0]) return null;
    const { rows } = await this.pool.query<{ turn: RunState['turn'] }>(
      `SELECT state->'turn' AS turn FROM pdfit_bot2_turns WHERE session_id=$1 ORDER BY created_at,id`, [id]);
    return { id, title: sessions[0].title, updatedAt: sessions[0].updated_at.toISOString(), turns: rows.map(row => row.turn) };
  }

  async run(id: string): Promise<Run | null> {
    await this.ready;
    const { rows } = await this.pool.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_bot2_turns WHERE id=$1`, [id]);
    return rows[0] ? runFrom(rows[0]) : null;
  }

  async view(id: string): Promise<RunView | null> {
    await this.ready;
    const { rows } = await this.pool.query<Omit<Row, 'state'> & { state: RunView['state'] }>(`SELECT session_id,phase,lease,expires_at,
      jsonb_build_object('turn',state->'turn','context',state->'context','pending',state->'pending') AS state
      FROM pdfit_bot2_turns WHERE id=$1`, [id]);
    const row = rows[0];
    return row ? { sessionId: row.session_id, phase: row.phase, lease: row.lease, expiresAt: row.expires_at, state: row.state } : null;
  }

  async lastFinished(sessionId: string): Promise<Run | null> {
    await this.ready;
    const { rows } = await this.pool.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_bot2_turns
      WHERE session_id=$1 AND phase='finished' ORDER BY created_at DESC,id DESC LIMIT 1`, [sessionId]);
    return rows[0] ? runFrom(rows[0]) : null;
  }

  async start(input: Bot2Start, state: RunState): Promise<Run> {
    return this.transaction(async client => {
      const sessionId = input.sessionId ?? randomUUID();
      if (!input.sessionId) {
        await client.query(`INSERT INTO pdfit_bot2_sessions(id,title,book) VALUES($1,$2,$3)`,
          [sessionId, state.turn.question.slice(0,100), state.context.book ? JSON.stringify(state.context.book) : null]);
      }
      const locked = await client.query(`SELECT id FROM pdfit_bot2_sessions WHERE id=$1 FOR UPDATE`, [sessionId]);
      if (!locked.rowCount) throw new Bot2Conflict('Session not found.', 404);
      const active = await client.query(`SELECT id FROM pdfit_bot2_turns WHERE session_id=$1 AND phase <> 'finished'`, [sessionId]);
      if (active.rowCount) throw new Bot2Conflict('A turn is already running in this session.');
      const lease = randomUUID();
      const expiresAt = new Date(Date.now() + RUN_TTL_MS);
      const inserted = await client.query(`INSERT INTO pdfit_bot2_turns(id,session_id,phase,lease,state,expires_at)
        VALUES($1,$2,'processing',$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`,
        [input.turnId, sessionId, lease, JSON.stringify(state), expiresAt]);
      if (!inserted.rowCount) throw new Bot2Conflict('This turn has already been submitted.');
      await client.query(`UPDATE pdfit_bot2_sessions SET updated_at=now() WHERE id=$1`, [sessionId]);
      return { sessionId, lease, phase: 'processing', state, expiresAt };
    });
  }

  async acceptReceipt(id: string, update: (run: Run) => void, evidence?: { commandId: string; tabId: string; digest: string; owner: string; consumerId?: string }): Promise<Run> {
    return this.transaction(async client => {
      const { rows } = await client.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_bot2_turns WHERE id=$1 FOR UPDATE`, [id]);
      if (!rows[0]) throw new Bot2Conflict('Turn not found.', 404);
      const run = runFrom(rows[0]);
      if (evidence) {
        if (run.state.context.tabId !== evidence.tabId) throw new Bot2Conflict('This command belongs to another tab.');
        const previous = run.state.receiptDigests?.[evidence.commandId];
        if (previous) {
          if (previous !== evidence.digest) throw new Bot2Conflict('This command already has a different receipt.');
          return { ...run, replayed: true };
        }
      }
      if (run.phase !== 'waiting' || !run.state.pending || run.state.pending.delivered === false || run.state.pending.started === false ||
          run.state.pending.consumerId && run.state.pending.consumerId !== evidence?.consumerId) throw new Bot2Conflict('The command is no longer waiting for this receipt.');
      if (run.expiresAt.getTime() <= Date.now()) throw new Bot2Conflict('The command expired.');
      update(run);
      if (evidence) {
        (run.state.receiptDigests ??= {})[evidence.commandId] = evidence.digest;
        run.state.owner = evidence.owner;
      }
      run.phase = 'processing';
      run.lease = randomUUID();
      run.expiresAt = new Date(Date.now() + RUN_TTL_MS);
      await client.query(`UPDATE pdfit_bot2_turns SET phase=$2,lease=$3,state=$4,expires_at=$5 WHERE id=$1`,
        [id, run.phase, run.lease, JSON.stringify(run.state), run.expiresAt]);
      await client.query(`UPDATE pdfit_bot2_sessions SET updated_at=now() WHERE id=$1`, [run.sessionId]);
      return run;
    });
  }

  async claimCommand(id: string, tabId: string, verify?: (run: Run) => boolean, consumerId?: string): Promise<{ run: Run; command?: NonNullable<RunState['pending']>['command'] }> {
    return this.transaction(async client => {
      const { rows } = await client.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_bot2_turns WHERE id=$1 FOR UPDATE`, [id]);
      if (!rows[0]) throw new Bot2Conflict('Turn not found.', 404);
      const run = runFrom(rows[0]);
      if (run.state.context.tabId !== tabId) throw new Bot2Conflict('This turn belongs to another tab.');
      const pending = run.state.pending;
      if (run.phase !== 'waiting' || !pending || pending.delivered !== false && !(consumerId && pending.started === false)) return { run };
      if (verify && !verify(run)) throw new Bot2Conflict('The original document or its revision changed.');
      if (run.expiresAt.getTime() <= Date.now()) throw new Bot2Conflict('The command expired.');
      // Delivery and execution are distinct. A lost poll can recover an unstarted command,
      // but after the browser acknowledges execution no other consumer can receive it.
      pending.delivered = true;
      if (consumerId) { pending.consumerId = consumerId; pending.started = false; }
      run.expiresAt = new Date(Date.now() + COMMAND_TTL_MS);
      await client.query('UPDATE pdfit_bot2_turns SET state=$2,expires_at=$3 WHERE id=$1', [id, JSON.stringify(run.state), run.expiresAt]);
      return { run, command: pending.command };
    });
  }

  async beginCommand(id: string, tabId: string, commandId: string, consumerId: string) {
    return this.transaction(async client => {
      const { rows } = await client.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_bot2_turns WHERE id=$1 FOR UPDATE`, [id]);
      const run = rows[0] && runFrom(rows[0]);
      const pending = run?.state.pending;
      if (!run || run.phase !== 'waiting' || run.expiresAt.getTime() <= Date.now() || run.state.context.tabId !== tabId ||
          !pending?.delivered || pending.command.id !== commandId || pending.consumerId !== consumerId) throw new Bot2Conflict('This command is no longer assigned to this browser execution.');
      pending.started = true;
      await client.query(`UPDATE pdfit_bot2_turns SET state=$2,expires_at=now()+interval '90 seconds' WHERE id=$1`, [id, JSON.stringify(run.state)]);
    });
  }

  async heartbeat(id: string, tabId: string, commandId: string) {
    await this.ready;
    const result = await this.pool.query(`UPDATE pdfit_bot2_turns SET expires_at=now()+interval '90 seconds'
      WHERE id=$1 AND phase='waiting' AND expires_at>now() AND state->'context'->>'tabId'=$2
      AND state->'pending'->'command'->>'id'=$3 AND state->'pending'->>'delivered'='true'`, [id, tabId, commandId]);
    return result.rowCount === 1;
  }

  async save(run: Run, phase: Run['phase'], assets: (Bot2Media & { id: string })[] = []): Promise<boolean> {
    return this.transaction(async client => {
      const expiresAt = new Date(Date.now() + (phase === 'waiting' ? COMMAND_TTL_MS : RUN_TTL_MS));
      if (phase === 'finished') removeImageInputs(run.state);
      const result = await client.query(`UPDATE pdfit_bot2_turns SET phase=$3,lease=$4,state=$5,expires_at=$6
        WHERE id=$1 AND phase='processing' AND lease=$2`,
        [run.state.turn.id, run.lease, phase, phase === 'processing' ? run.lease : null, JSON.stringify(run.state), expiresAt]);
      if (!result.rowCount) return false;
      for (const asset of assets) {
        await client.query(`INSERT INTO pdfit_bot2_assets(id,turn_id,mime_type,bytes) VALUES($1,$2,$3,$4)`,
          [asset.id, run.state.turn.id, asset.mimeType, asset.bytes]);
      }
      await client.query(`UPDATE pdfit_bot2_sessions SET updated_at=now() WHERE id=$1`, [run.sessionId]);
      run.phase = phase;
      run.expiresAt = expiresAt;
      return true;
    });
  }

  async cancel(id: string, tabId?: string, sessionId?: string): Promise<Run> {
    return this.transaction(async client => {
      const { rows } = await client.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_bot2_turns WHERE id=$1 FOR UPDATE`, [id]);
      if (!rows[0]) throw new Bot2Conflict('Turn not found.', 404);
      const run = runFrom(rows[0]);
      // A reader reopening their own saved session may deliberately cancel its interrupted turn.
      // Only the originating tab can submit a command receipt. Cancellation never replays it.
      if (sessionId ? run.sessionId !== sessionId : run.state.context.tabId !== tabId) throw new Bot2Conflict('The session or tab does not match this turn.');
      if (run.phase === 'finished') return run;
      markInterrupted(run.state, 'cancelled');
      run.state.pending = undefined;
      removeImageInputs(run.state);
      await client.query(`UPDATE pdfit_bot2_turns SET phase='finished',lease=NULL,state=$2 WHERE id=$1`, [id, JSON.stringify(run.state)]);
      await client.query(`UPDATE pdfit_bot2_sessions SET updated_at=now() WHERE id=$1`, [run.sessionId]);
      return { ...run, phase: 'finished', lease: null };
    });
  }

  async asset(id: string): Promise<Bot2Media | null> {
    await this.ready;
    const { rows } = await this.pool.query<{ bytes: Buffer; mime_type: string }>(`SELECT bytes,mime_type FROM pdfit_bot2_assets WHERE id=$1`, [id]);
    return rows[0] ? { bytes: rows[0].bytes, mimeType: rows[0].mime_type } : null;
  }
}
