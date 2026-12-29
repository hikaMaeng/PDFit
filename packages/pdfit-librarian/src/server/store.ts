import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { LibrarianSession, LibrarianStart } from '../common/protocol/librarian/index.js';
import type { LibrarianMedia, Run, RunState, RunView } from './types.js';

const deadline = "clock_timestamp() + interval '90 seconds'";

type Row = { session_id: string; phase: Run['phase']; lease: string | null; state: RunState; expires_at: Date };
const runFrom = (row: Row): Run => ({ sessionId: row.session_id, phase: row.phase, lease: row.lease, state: row.state, expiresAt: row.expires_at });

export class LibrarianConflict extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

// A browser write and its receipt are separate commits. Remember only the
// evidence needed to check the write, never a command that could be reissued.
function rememberWrite(state: RunState) {
  const pending = state.pending;
  if (!pending?.delivered || pending.started === false || pending.command.action !== 'comments.create') return;
  const { command } = pending;
  const book = command.args.referenceBook as { folder?: string; filename?: string } | undefined;
  const folder = book?.folder ?? null;
  const filename = book?.filename ?? null;
  state.unverified = { id: command.id, folder, filename, body: String(command.args.body ?? '').trim(), consumer: pending.consumerId };
}

async function reconcileComment(client: Pick<PoolClient, 'query'>, state: Pick<RunState, 'turn' | 'unverified'>) {
  const proof = state.unverified;
  const step = proof && state.turn.steps.find(s => s.id === proof.id && s.status === 'unknown');
  if (!proof || !step) return false;
  const found = await client.query(`SELECT 1 FROM library_comments WHERE id=$1
    AND folder IS NOT DISTINCT FROM $2 AND filename IS NOT DISTINCT FROM $3 AND body=$4`,
    [proof.id, proof.folder, proof.filename, proof.body]);
  if (!found.rowCount) return false;
  step.status = 'done';
  step.message = '명령 ID와 저장된 코멘트를 대조해 반영을 확인했습니다.';
  state.turn.answer = (state.turn.status === 'cancelled' ? '요청을 취소했습니다. ' : '후속 처리가 중단됐습니다. ') +
    '코멘트는 이미 저장됐습니다. 다시 작성할 필요가 없습니다.';
  delete state.unverified;
  return true;
}

function markInterrupted(state: RunState, status: 'incomplete' | 'cancelled') {
  rememberWrite(state);
  state.turn.status = status;
  delete state.turn.activity;
  const pending = state.pending;
  const unstarted = pending?.delivered === false || pending?.started === false;
  const detail = !pending ? `서버가 90초 동안 실행권을 갱신하지 못했습니다. 모델 호출 ${state.modelRounds}회 중 응답 ${state.turn.rounds?.length ?? 0}회를 기록했습니다.`
    : unstarted ? '브라우저에서 명령을 시작하지 않았습니다.' : '브라우저에서 명령을 시작했지만 결과를 확인하지 못했습니다. 다시 요청하기 전에 반영 여부를 확인해 주세요.';
  state.turn.answer ||= status === 'cancelled' ? '작업을 취소했습니다. 이미 반영된 작업은 유지됩니다.' : detail;
  state.turn.steps.forEach(step => {
    if (step.status === 'running') {
      step.status = unstarted ? 'failed' : 'unknown';
      step.message = unstarted ? '실행 전 중단됐습니다.' : '결과를 확인하지 못했습니다.';
    }
  });
}

export class LibrarianStore {
  private readonly ready: Promise<void>;

  constructor(private readonly pool: Pool) {
    this.ready = this.initialize();
    void this.ready.catch(() => undefined);
  }

  private async initialize(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS pdfit_librarian_sessions (
        id UUID PRIMARY KEY, title TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS pdfit_librarian_turns (
        id UUID PRIMARY KEY, session_id UUID NOT NULL REFERENCES pdfit_librarian_sessions(id) ON DELETE CASCADE,
        phase TEXT NOT NULL CHECK (phase IN ('processing', 'waiting', 'finished')),
        lease UUID, state JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS pdfit_librarian_turns_session ON pdfit_librarian_turns(session_id, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS pdfit_librarian_turns_active_session ON pdfit_librarian_turns(session_id) WHERE phase <> 'finished';
      CREATE TABLE IF NOT EXISTS pdfit_librarian_assets (
        id UUID PRIMARY KEY, turn_id UUID NOT NULL REFERENCES pdfit_librarian_turns(id) ON DELETE CASCADE,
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

  private async closeExpired(client: PoolClient, row: Row, actor?: string) {
    const turn = row.state.turn;
    markInterrupted(row.state, 'incomplete');
    await reconcileComment(client, row.state);
    console.warn('[librarian] Lease expired', turn.id, row.phase, row.state.owner, actor, row.expires_at, row.state.pending?.command.id);
    delete row.state.pending;
    await client.query(`UPDATE pdfit_librarian_turns SET phase='finished',lease=NULL,state=$2 WHERE id=$1`, [turn.id, JSON.stringify(row.state)]);
    await client.query(`UPDATE pdfit_librarian_sessions SET updated_at=now() WHERE id=$1`, [row.session_id]);
  }

  // Only the database clock can revoke a lease. A GET never runs recovery.
  async expire(actor?: string): Promise<void> {
    await this.transaction(async client => {
      const { rows } = await client.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_librarian_turns
        WHERE phase <> 'finished' AND expires_at <= clock_timestamp() FOR UPDATE SKIP LOCKED`);
      for (const row of rows) {
        await this.closeExpired(client, row, actor);
      }
    });
  }

  async list(): Promise<LibrarianSession[]> {
    await this.ready;
    const { rows } = await this.pool.query<{ id: string; title: string; updated_at: Date }>(
      `SELECT id,title,updated_at FROM pdfit_librarian_sessions ORDER BY updated_at DESC,id LIMIT 200`);
    return rows.map(row => ({ id: row.id, title: row.title, updatedAt: row.updated_at.toISOString(), turns: [] }));
  }

  /** The conversation whose turn is still running, so that a reloaded screen can return to it. */
  async running(): Promise<string | null> {
    await this.ready;
    const { rows } = await this.pool.query<{ session_id: string }>(
      `SELECT session_id FROM pdfit_librarian_turns WHERE phase <> 'finished' ORDER BY created_at DESC LIMIT 1`);
    return rows[0]?.session_id ?? null;
  }

  async session(id: string): Promise<LibrarianSession | null> {
    await this.ready;
    const { rows: sessions } = await this.pool.query<{ id: string; title: string; updated_at: Date }>(
      `SELECT id,title,updated_at FROM pdfit_librarian_sessions WHERE id=$1`, [id]);
    if (!sessions[0]) return null;
    const { rows } = await this.pool.query<{ unverified?: RunState['unverified']; turn: RunState['turn'] }>(
      `SELECT state->'unverified' AS unverified, state->'turn' AS turn FROM pdfit_librarian_turns WHERE session_id=$1 ORDER BY created_at,id`, [id]);
    // A commit may have reached PostgreSQL after expiry without any receipt.
    for (const row of rows) if (row.unverified) await reconcileComment(this.pool, row);
    return { id, title: sessions[0].title, updatedAt: sessions[0].updated_at.toISOString(), turns: rows.map(row => row.turn) };
  }

  async run(id: string): Promise<Run | null> {
    await this.ready;
    const { rows } = await this.pool.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_librarian_turns WHERE id=$1`, [id]);
    return rows[0] ? runFrom(rows[0]) : null;
  }

  async view(id: string): Promise<RunView | null> {
    await this.ready;
    const { rows } = await this.pool.query<Omit<Row, 'state'> & { state: RunView['state'] }>(`SELECT session_id,phase,lease,expires_at,
      jsonb_build_object('turn',state->'turn','context',state->'context','pending',state->'pending') AS state
      FROM pdfit_librarian_turns WHERE id=$1`, [id]);
    const row = rows[0];
    return row ? { sessionId: row.session_id, phase: row.phase, lease: row.lease, expiresAt: row.expires_at, state: row.state } : null;
  }

  async lastFinished(sessionId: string): Promise<Run | null> {
    await this.ready;
    const { rows } = await this.pool.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_librarian_turns
      WHERE session_id=$1 AND phase='finished' ORDER BY created_at DESC,id DESC LIMIT 1`, [sessionId]);
    return rows[0] ? runFrom(rows[0]) : null;
  }

  async start(input: LibrarianStart, state: RunState): Promise<Run> {
    return this.transaction(async client => {
      const sessionId = input.sessionId ?? randomUUID();
      if (!input.sessionId) {
        await client.query(`INSERT INTO pdfit_librarian_sessions(id,title) VALUES($1,$2)`, [sessionId, state.turn.question.slice(0,100)]);
      }
      const locked = await client.query(`SELECT id FROM pdfit_librarian_sessions WHERE id=$1 FOR UPDATE`, [sessionId]);
      if (!locked.rowCount) throw new LibrarianConflict('Session not found.', 404);
      const active = await client.query(`SELECT id FROM pdfit_librarian_turns WHERE session_id=$1 AND phase <> 'finished'`, [sessionId]);
      if (active.rowCount) throw new LibrarianConflict('A turn is already running in this session.');
      if (state.parentTurn !== undefined) {
        const last = await client.query(`SELECT id FROM pdfit_librarian_turns WHERE session_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1`, [sessionId]);
        if ((last.rows[0]?.id ?? '') !== state.parentTurn) throw new LibrarianConflict('Conversation changed. Refresh before sending.');
      }
      const lease = randomUUID();
      // Only reader attachments appear in the public asset list.
      const images = (input.images ?? []).map(image => ({ id: randomUUID(), image }));
      if (images.length) state.turn.images = images.map(({ id, image }) => ({ id, name: image.name }));
      if (input.uploads?.length) state.turn.uploads = input.uploads;
      const inserted = await client.query<{ expires_at: Date }>(`INSERT INTO pdfit_librarian_turns(id,session_id,phase,lease,state,expires_at)
        VALUES($1,$2,'processing',$3,$4,${deadline}) ON CONFLICT DO NOTHING RETURNING expires_at`,
        [input.turnId, sessionId, lease, JSON.stringify(state)]);
      if (!inserted.rowCount) throw new LibrarianConflict('This turn has already been submitted.');
      for (const { id, image } of images) {
        await client.query('INSERT INTO pdfit_librarian_assets(id,turn_id,mime_type,bytes) VALUES($1,$2,$3,$4)',
          [id, input.turnId, image.mimeType, Buffer.from(image.base64, 'base64')]);
      }
      await client.query(`UPDATE pdfit_librarian_sessions SET updated_at=now() WHERE id=$1`, [sessionId]);
      return { sessionId, lease, phase: 'processing', state, expiresAt: inserted.rows[0].expires_at };
    });
  }

  async acceptReceipt(id: string, update: (run: Run) => void, evidence?: { commandId: string; tabId: string; digest: string; owner: string; consumerId?: string }): Promise<Run> {
    return this.transaction(async client => {
      const { rows } = await client.query<Row & { expired: boolean }>(`SELECT session_id,phase,lease,state,expires_at,
        expires_at <= clock_timestamp() AS expired FROM pdfit_librarian_turns WHERE id=$1 FOR UPDATE`, [id]);
      if (!rows[0]) throw new LibrarianConflict('Turn not found.', 404);
      const run = runFrom(rows[0]);
      if (evidence) {
        if (run.state.context.tabId !== evidence.tabId) throw new LibrarianConflict('This command belongs to another tab.');
        // A late acknowledgement may establish a fact but cannot restart a terminal run.
        const proof = run.state.unverified;
        if (run.phase === 'finished' && proof?.id === evidence.commandId && proof.consumer === evidence.consumerId &&
            await reconcileComment(client, run.state)) {
          (run.state.receiptDigests ??= {})[evidence.commandId] = evidence.digest;
          await client.query('UPDATE pdfit_librarian_turns SET state=$2 WHERE id=$1', [id, JSON.stringify(run.state)]);
          return { ...run, replayed: true };
        }
        const previous = run.state.receiptDigests?.[evidence.commandId];
        if (previous) {
          if (previous !== evidence.digest) throw new LibrarianConflict('This command already has a different receipt.');
          return { ...run, replayed: true };
        }
      }
      if (run.phase !== 'waiting' || !run.state.pending || run.state.pending.delivered === false || run.state.pending.started === false ||
          run.state.pending.consumerId && run.state.pending.consumerId !== evidence?.consumerId) throw new LibrarianConflict('The command is no longer waiting for this receipt.');
      if (rows[0].expired) {
        // The same transition applies whether the timer or receipt gets the row first.
        if (!evidence || evidence.commandId !== run.state.pending.command.id) throw new LibrarianConflict('The command expired.');
        await this.closeExpired(client, rows[0], evidence.owner);
        return { ...run, phase: 'finished', lease: null, replayed: true };
      }
      update(run);
      if (evidence) {
        (run.state.receiptDigests ??= {})[evidence.commandId] = evidence.digest;
        run.state.owner = evidence.owner;
      }
      run.phase = 'processing';
      run.lease = randomUUID();
      const renewed = await client.query<{ expires_at: Date }>(`UPDATE pdfit_librarian_turns SET phase=$2,lease=$3,state=$4,expires_at=${deadline}
        WHERE id=$1 RETURNING expires_at`,
        [id, run.phase, run.lease, JSON.stringify(run.state)]);
      run.expiresAt = renewed.rows[0].expires_at;
      await client.query(`UPDATE pdfit_librarian_sessions SET updated_at=now() WHERE id=$1`, [run.sessionId]);
      return run;
    });
  }

  async claimCommand(id: string, tabId: string, verify?: (run: Run) => boolean, consumerId?: string): Promise<{ run: Run; command?: NonNullable<RunState['pending']>['command'] }> {
    return this.transaction(async client => {
      const { rows } = await client.query<Row & { expired: boolean }>(`SELECT session_id,phase,lease,state,expires_at,
        expires_at <= clock_timestamp() AS expired FROM pdfit_librarian_turns WHERE id=$1 FOR UPDATE`, [id]);
      if (!rows[0]) throw new LibrarianConflict('Turn not found.', 404);
      const run = runFrom(rows[0]);
      if (run.state.context.tabId !== tabId) throw new LibrarianConflict('This turn belongs to another tab.');
      const pending = run.state.pending;
      if (run.phase !== 'waiting' || !pending || pending.delivered !== false && !(consumerId && pending.started === false)) return { run };
      if (verify && !verify(run)) throw new LibrarianConflict('The original document or its revision changed.');
      if (rows[0].expired) throw new LibrarianConflict('The command expired.');
      // Delivery and execution are distinct. A lost poll can recover an unstarted command,
      // but after the browser acknowledges execution no other consumer can receive it.
      pending.delivered = true;
      if (consumerId) { pending.consumerId = consumerId; pending.started = false; }
      const renewed = await client.query<{ expires_at: Date }>(`UPDATE pdfit_librarian_turns SET state=$2,expires_at=${deadline}
        WHERE id=$1 RETURNING expires_at`, [id, JSON.stringify(run.state)]);
      run.expiresAt = renewed.rows[0].expires_at;
      return { run, command: pending.command };
    });
  }

  async beginCommand(id: string, tabId: string, commandId: string, consumerId: string) {
    return this.transaction(async client => {
      const { rows } = await client.query<Row & { expired: boolean }>(`SELECT session_id,phase,lease,state,expires_at,
        expires_at <= clock_timestamp() AS expired FROM pdfit_librarian_turns WHERE id=$1 FOR UPDATE`, [id]);
      const run = rows[0] && runFrom(rows[0]);
      const pending = run?.state.pending;
      if (!run || run.phase !== 'waiting' || rows[0].expired || run.state.context.tabId !== tabId ||
          !pending?.delivered || pending.command.id !== commandId || pending.consumerId !== consumerId) throw new LibrarianConflict('This command is no longer assigned to this browser execution.');
      pending.started = true;
      await client.query(`UPDATE pdfit_librarian_turns SET state=$2,expires_at=${deadline} WHERE id=$1`, [id, JSON.stringify(run.state)]);
    });
  }

  // A previous worker must never renew the next round or a browser command.
  async renewProcessing(id: string, lease: string) {
    const result = await this.pool.query(`UPDATE pdfit_librarian_turns SET expires_at=${deadline}
      WHERE id=$1 AND phase='processing' AND lease=$2 AND expires_at>clock_timestamp()`, [id, lease]);
    return result.rowCount === 1;
  }

  async heartbeat(id: string, tabId: string, commandId: string) {
    await this.ready;
    const result = await this.pool.query(`UPDATE pdfit_librarian_turns SET expires_at=${deadline}
      WHERE id=$1 AND phase='waiting' AND expires_at>clock_timestamp() AND state->'context'->>'tabId'=$2
      AND state->'pending'->'command'->>'id'=$3 AND state->'pending'->>'delivered'='true'`, [id, tabId, commandId]);
    return result.rowCount === 1;
  }

  async save(run: Run, phase: Run['phase'], assets: (LibrarianMedia & { id: string })[] = []): Promise<boolean> {
    return this.transaction(async client => {
      const result = await client.query<{ expires_at: Date }>(`UPDATE pdfit_librarian_turns SET phase=$3,lease=$4,state=$5,expires_at=${deadline}
        WHERE id=$1 AND phase='processing' AND lease=$2 AND expires_at>clock_timestamp() RETURNING expires_at`,
        [run.state.turn.id, run.lease, phase, phase === 'processing' ? run.lease : null, JSON.stringify(run.state)]);
      if (!result.rowCount) return false;
      for (const asset of assets) {
        await client.query(`INSERT INTO pdfit_librarian_assets(id,turn_id,mime_type,bytes) VALUES($1,$2,$3,$4)`,
          [asset.id, run.state.turn.id, asset.mimeType, asset.bytes]);
      }
      await client.query(`UPDATE pdfit_librarian_sessions SET updated_at=now() WHERE id=$1`, [run.sessionId]);
      run.phase = phase;
      run.expiresAt = result.rows[0].expires_at;
      return true;
    });
  }

  async cancel(id: string, tabId?: string, sessionId?: string, partial?: string): Promise<Run> {
    return this.transaction(async client => {
      const { rows } = await client.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_librarian_turns WHERE id=$1 FOR UPDATE`, [id]);
      if (!rows[0]) throw new LibrarianConflict('Turn not found.', 404);
      const run = runFrom(rows[0]);
      // A reader reopening their own saved session may deliberately cancel its interrupted turn.
      // Only the originating tab can submit a command receipt. Cancellation never replays it.
      if (sessionId ? run.sessionId !== sessionId : run.state.context.tabId !== tabId) throw new LibrarianConflict('The session or tab does not match this turn.');
      if (run.phase === 'finished') return run;
      if (partial && run.phase === 'processing' && run.state.sent?.count === run.state.messages.length) {
        run.state.messages.push({ role: 'assistant', content: partial });
      }
      markInterrupted(run.state, 'cancelled');
      await reconcileComment(client, run.state);
      run.state.pending = undefined;
      await client.query(`UPDATE pdfit_librarian_turns SET phase='finished',lease=NULL,state=$2 WHERE id=$1`, [id, JSON.stringify(run.state)]);
      await client.query(`UPDATE pdfit_librarian_sessions SET updated_at=now() WHERE id=$1`, [run.sessionId]);
      return { ...run, phase: 'finished', lease: null };
    });
  }

  async asset(id: string): Promise<LibrarianMedia | null> {
    await this.ready;
    const { rows } = await this.pool.query<{ bytes: Buffer; mime_type: string }>(`SELECT bytes,mime_type FROM pdfit_librarian_assets WHERE id=$1`, [id]);
    return rows[0] ? { bytes: rows[0].bytes, mimeType: rows[0].mime_type } : null;
  }
}
