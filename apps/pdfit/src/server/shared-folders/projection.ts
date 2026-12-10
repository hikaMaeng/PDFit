import type { Pool } from 'pg';
import type { SharedFile } from './index.js';
import { assertId, assertLabel, assertPath } from './validation.js';

// Both tables live in each account's own database and have no automatic cleanup.
// shared_file_projection: one row per (root_id, path); a deletion keeps the row (present = false) and its label.
// shared_file_cursor: one row per (root_id, prefix) ever synced.
// The statements go as one query so PostgreSQL runs them, and holds the lock, in a single transaction.
const PROJECTION_SCHEMA = `
  SELECT pg_advisory_xact_lock(hashtextextended('pdfit:shared-file-projection', 0));
  CREATE TABLE IF NOT EXISTS shared_file_projection (
    root_id text NOT NULL,
    path text COLLATE "C" NOT NULL,
    revision text,
    present boolean NOT NULL,
    sequence bigint NOT NULL,
    label text,
    PRIMARY KEY (root_id, path),
    CHECK (present = (revision IS NOT NULL))
  );
  CREATE TABLE IF NOT EXISTS shared_file_cursor (
    root_id text NOT NULL,
    prefix text NOT NULL,
    last_sequence bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (root_id, prefix)
  );
`;

// Run as the account database owner during provisioning. The runtime role needs only
// SELECT, INSERT and UPDATE on these two tables; granting them is the provisioner's job.
export async function initializeSharedFileProjection(client: Pick<Pool, 'query'>): Promise<void> {
  await client.query(PROJECTION_SCHEMA);
}

export async function listSharedFiles(pool: Pool, rootId: string): Promise<Array<SharedFile & { label: string | null }>> {
  assertId(rootId, 'rootId');
  const { rows } = await pool.query<SharedFile & { label: string | null }>(
    'SELECT path, revision, label FROM shared_file_projection WHERE root_id = $1 AND present ORDER BY path',
    [rootId]);
  return rows;
}

// False when the path is not currently present in this account's projection.
export async function setSharedFileLabel(pool: Pool, rootId: string, path: string, label: string): Promise<boolean> {
  assertId(rootId, 'rootId');
  assertPath(path);
  assertLabel(label);
  const result = await pool.query(
    'UPDATE shared_file_projection SET label = $3 WHERE root_id = $1 AND path = $2 AND present',
    [rootId, path, label]);
  return result.rowCount === 1;
}
