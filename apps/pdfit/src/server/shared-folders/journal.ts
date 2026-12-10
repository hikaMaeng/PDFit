import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { transaction } from './transaction.js';
import { assertId, assertPrefix, copyChanges, type SharedChange } from './validation.js';

const SYNC_BATCH_CHANGES = 500;

// The control database holds only root IDs, operation keys, paths and revisions.
// shared_folder_roots: one row per root_id, kept for the root's life; its row lock orders that root's writers.
// shared_folder_operations: one row per (root_id, operation_id), the retry key.
// shared_folder_changes: one row per (root_id, sequence).
// The last two grow without bound and nothing clears them: purge and compaction are not implemented.
const JOURNAL_SCHEMA = `
  CREATE TABLE IF NOT EXISTS shared_folder_roots (
    root_id text PRIMARY KEY,
    last_sequence bigint NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS shared_folder_operations (
    root_id text NOT NULL REFERENCES shared_folder_roots,
    operation_id text NOT NULL,
    payload_hash text NOT NULL,
    PRIMARY KEY (root_id, operation_id)
  );
  CREATE TABLE IF NOT EXISTS shared_folder_changes (
    root_id text NOT NULL REFERENCES shared_folder_roots,
    sequence bigint NOT NULL,
    path text NOT NULL,
    revision text,
    PRIMARY KEY (root_id, sequence)
  );
`;

type ChangeRow = { sequence: string; path: string; revision: string | null };

async function lockRoot(client: PoolClient, rootId: string): Promise<string> {
  await client.query('INSERT INTO shared_folder_roots (root_id) VALUES ($1) ON CONFLICT DO NOTHING', [rootId]);
  const root = await client.query<{ last_sequence: string }>(
    'SELECT last_sequence FROM shared_folder_roots WHERE root_id = $1 FOR UPDATE', [rootId]);
  return root.rows[0].last_sequence;
}

async function appendChanges(
  client: PoolClient, rootId: string, operationId: string, sequence: string, batch: readonly SharedChange[],
): Promise<void> {
  const hash = createHash('sha256').update(JSON.stringify(batch.map(({ path, revision }) => [path, revision]))).digest('hex');
  const previous = await client.query<{ payload_hash: string }>(
    'SELECT payload_hash FROM shared_folder_operations WHERE root_id = $1 AND operation_id = $2',
    [rootId, operationId]);
  if (previous.rows[0]) {
    if (previous.rows[0].payload_hash !== hash) throw new Error('Operation ID reused with a different payload');
    return;
  }
  await client.query(
    'INSERT INTO shared_folder_operations (root_id, operation_id, payload_hash) VALUES ($1, $2, $3)',
    [rootId, operationId, hash]);
  await client.query(
    `INSERT INTO shared_folder_changes (root_id, sequence, path, revision)
     SELECT $1, $2::bigint + change.ordinal, change.path, change.revision
     FROM unnest($3::text[], $4::text[]) WITH ORDINALITY AS change(path, revision, ordinal)`,
    [rootId, sequence, batch.map((change) => change.path), batch.map((change) => change.revision)]);
  await client.query(
    'UPDATE shared_folder_roots SET last_sequence = last_sequence + $2 WHERE root_id = $1',
    [rootId, batch.length]);
}

export function createSharedFolderJournal(control: Pool) {
  return {
    async initialize(): Promise<void> {
      await transaction(control, async (client) => {
        // Concurrent CREATE TABLE IF NOT EXISTS can still fail on a catalog unique key.
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('pdfit:shared-folder-journal', 0))");
        await client.query(JOURNAL_SCHEMA);
      });
    },

    async latestSequence(rootId: string): Promise<string> {
      assertId(rootId, 'rootId');
      const result = await control.query<{ last_sequence: string }>(
        'SELECT last_sequence FROM shared_folder_roots WHERE root_id=$1', [rootId],
      );
      return result.rows[0]?.last_sequence ?? '0';
    },

    async record(rootId: string, operationId: string, changes: ReadonlyArray<SharedChange>): Promise<void> {
      assertId(rootId, 'rootId');
      assertId(operationId, 'operationId');
      const batch = copyChanges(changes);
      await transaction(control, async (client) => {
        const sequence = await lockRoot(client, rootId);
        await appendChanges(client, rootId, operationId, sequence, batch);
      });
    },

    async reconcile(
      rootId: string,
      operationId: string,
      scan: (previous: Array<{ path: string; revision: string }>) => Promise<readonly SharedChange[]>,
    ): Promise<void> {
      assertId(rootId, 'rootId');
      assertId(operationId, 'operationId');
      await transaction(control, async (client) => {
        // Serialize observation, fixture mutations and journal append for this physical root.
        const sequence = await lockRoot(client, rootId);
        const current = await client.query<{ path: string; revision: string }>(
          `SELECT path, revision FROM (
             SELECT DISTINCT ON (path) path, revision FROM shared_folder_changes
             WHERE root_id = $1 ORDER BY path, sequence DESC
           ) AS newest WHERE revision IS NOT NULL`, [rootId]);
        const changes = copyChanges(await scan(current.rows));
        if (changes.length) await appendChanges(client, rootId, operationId, sequence, changes);
      });
    },
    // The caller must have verified the account's membership for this root and prefix.
    async sync(scope: { pool: Pool; rootId: string; prefix: string }): Promise<void> {
      const { pool, rootId, prefix } = scope;
      assertId(rootId, 'rootId');
      assertPrefix(prefix);
      const root = await control.query<{ last_sequence: string }>(
        'SELECT last_sequence FROM shared_folder_roots WHERE root_id = $1', [rootId]);
      // Catch up to what was committed when this call started, so steady writers cannot keep it looping.
      const target = BigInt(root.rows[0]?.last_sequence ?? 0);
      const within = prefix ? `${prefix}/` : '';

      let caughtUp = target === 0n;
      while (!caughtUp) {
        caughtUp = await transaction(pool, async (account) => {
          await account.query(
            'INSERT INTO shared_file_cursor (root_id, prefix) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [rootId, prefix]);
          const locked = await account.query<{ last_sequence: string }>(
            'SELECT last_sequence FROM shared_file_cursor WHERE root_id = $1 AND prefix = $2 FOR UPDATE',
            [rootId, prefix]);
          const cursor = BigInt(locked.rows[0].last_sequence);
          if (cursor >= target) return true;

          const { rows } = await control.query<ChangeRow>(
            `SELECT sequence, path, revision FROM shared_folder_changes
             WHERE root_id = $1 AND sequence > $2 ORDER BY sequence LIMIT $3`,
            [rootId, cursor.toString(), SYNC_BATCH_CHANGES]);
          if (!rows.length || BigInt(rows[0].sequence) !== cursor + 1n) {
            throw new Error('Shared folder journal does not continue from the account cursor');
          }
          // One upsert cannot touch a row twice: keep the newest change of each authorized path.
          const latest = new Map<string, ChangeRow>();
          for (const row of rows) if (row.path.startsWith(within)) latest.set(row.path, row);
          if (latest.size) {
            const apply = [...latest.values()];
            // Cursors are per prefix, so overlapping prefixes replay the same rows. The sequence guard keeps
            // a lagging cursor from moving a row backwards, and the fixed order avoids deadlocks between them.
            // label is absent from the update list on purpose.
            await account.query(
              `INSERT INTO shared_file_projection AS existing (root_id, path, revision, present, sequence)
               SELECT $1, change.path, change.revision, change.revision IS NOT NULL, change.sequence
               FROM unnest($2::text[], $3::text[], $4::bigint[]) AS change(path, revision, sequence)
               ORDER BY change.path COLLATE "C"
               ON CONFLICT (root_id, path) DO UPDATE
               SET revision = EXCLUDED.revision, present = EXCLUDED.present, sequence = EXCLUDED.sequence
               WHERE existing.sequence < EXCLUDED.sequence`,
              [rootId, apply.map((row) => row.path), apply.map((row) => row.revision), apply.map((row) => row.sequence)]);
          }
          const last = BigInt(rows[rows.length - 1].sequence);
          await account.query(
            'UPDATE shared_file_cursor SET last_sequence = $3 WHERE root_id = $1 AND prefix = $2',
            [rootId, prefix, last.toString()]);
          return last >= target;
        });
      }
    },
  };
}
