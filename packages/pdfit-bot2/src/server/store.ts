import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Bot2Session, Bot2Start } from '../common/protocol/bot2/index.js';
import type { Bot2Media, Run, RunState } from './types.js';

export const RUN_TTL_MS = 60 * 60 * 1000;

type Row = { session_id: string; phase: Run['phase']; lease: string | null; state: RunState; expires_at: Date };
const runFrom = (row: Row): Run => ({ sessionId: row.session_id, phase: row.phase, lease: row.lease, state: row.state, expiresAt: row.expires_at });

export class Bot2Conflict extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

function markInterrupted(state: RunState, status: 'incomplete' | 'cancelled') {
  state.turn.status = status;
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

  async expire(): Promise<void> {
    await this.transaction(async client => {
      const { rows } = await client.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_bot2_turns
        WHERE phase <> 'finished' AND expires_at <= now() FOR UPDATE SKIP LOCKED`);
      for (const row of rows) {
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

  async start(input: Bot2Start, state: RunState): Promise<Run> {
    return this.transaction(async client => {
      const sessionId = input.sessionId ?? randomUUID();
      if (!input.sessionId) {
        await client.query(`INSERT INTO pdfit_bot2_sessions(id,title) VALUES($1,$2)`, [sessionId, state.turn.question.slice(0,100)]);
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

  async acceptReceipt(id: string, update: (run: Run) => void): Promise<Run> {
    return this.transaction(async client => {
      const { rows } = await client.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_bot2_turns WHERE id=$1 FOR UPDATE`, [id]);
      if (!rows[0]) throw new Bot2Conflict('Turn not found.', 404);
      const run = runFrom(rows[0]);
      if (run.phase !== 'waiting' || !run.state.pending || run.state.pending.delivered === false) throw new Bot2Conflict('The command is no longer waiting for a receipt.');
      if (run.expiresAt.getTime() <= Date.now()) throw new Bot2Conflict('The command expired.');
      update(run);
      run.phase = 'processing';
      run.lease = randomUUID();
      run.expiresAt = new Date(Date.now() + RUN_TTL_MS);
      await client.query(`UPDATE pdfit_bot2_turns SET phase=$2,lease=$3,state=$4,expires_at=$5 WHERE id=$1`,
        [id, run.phase, run.lease, JSON.stringify(run.state), run.expiresAt]);
      await client.query(`UPDATE pdfit_bot2_sessions SET updated_at=now() WHERE id=$1`, [run.sessionId]);
      return run;
    });
  }

  async claimCommand(id: string, tabId: string): Promise<{ run: Run; command?: NonNullable<RunState['pending']>['command'] }> {
    return this.transaction(async client => {
      const { rows } = await client.query<Row>(`SELECT session_id,phase,lease,state,expires_at FROM pdfit_bot2_turns WHERE id=$1 FOR UPDATE`, [id]);
      if (!rows[0]) throw new Bot2Conflict('Turn not found.', 404);
      const run = runFrom(rows[0]);
      if (run.state.context.tabId !== tabId) throw new Bot2Conflict('This turn belongs to another tab.');
      const pending = run.state.pending;
      if (run.phase !== 'waiting' || !pending || pending.delivered !== false) return { run };
      if (run.expiresAt.getTime() <= Date.now()) throw new Bot2Conflict('The command expired.');
      // A claimed command is never delivered a second time, even if the client loses its response.
      pending.delivered = true;
      await client.query('UPDATE pdfit_bot2_turns SET state=$2 WHERE id=$1', [id, JSON.stringify(run.state)]);
      return { run, command: pending.command };
    });
  }

  async save(run: Run, phase: Run['phase'], assets: (Bot2Media & { id: string })[] = []): Promise<boolean> {
    return this.transaction(async client => {
      const expiresAt = new Date(Date.now() + RUN_TTL_MS);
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
