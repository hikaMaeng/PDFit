
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { DriveAccount, DriveMount, DrivePairingClaim } from '../../common/protocol/free-drive/index.js';

export interface Grant {
  grant_id: string;
  request_secret: string;
}

export interface MountedFolder extends Grant {
  folder_id: string;
  resource_key: string | null;
}

export function createFreeDriveStore(pool: Pool) {
  return {
    async ensureSchema() {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS free_drive_accounts (
          owner text NOT NULL,
          id uuid NOT NULL,
          subject text NOT NULL,
          email text NOT NULL,
          grant_id uuid NOT NULL UNIQUE,
          request_secret text NOT NULL,
          PRIMARY KEY(owner,id),
          UNIQUE(owner,subject)
        );
        CREATE TABLE IF NOT EXISTS free_drive_mounts (
          owner text NOT NULL,
          id uuid NOT NULL,
          account_id uuid NOT NULL,
          folder_id text NOT NULL,
          resource_key text,
          name text NOT NULL,
          PRIMARY KEY(owner,id),
          UNIQUE(owner,account_id,folder_id),
          FOREIGN KEY(owner,account_id) REFERENCES free_drive_accounts(owner,id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS free_drive_pairings (
          id uuid PRIMARY KEY,
          owner text NOT NULL,
          request_secret text NOT NULL,
          expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
        );
        CREATE INDEX IF NOT EXISTS free_drive_pairing_expiry ON free_drive_pairings (expires_at);
        CREATE TABLE IF NOT EXISTS free_drive_retired (
          grant_id uuid PRIMARY KEY,
          owner text NOT NULL,
          request_secret text NOT NULL
        );
      `);
    },
    async state(owner: string) {
      const [accounts, mounts] = await Promise.all([
        pool.query<DriveAccount>('SELECT id,email FROM free_drive_accounts WHERE owner=$1 ORDER BY email,id', [owner]),
        pool.query<DriveMount>('SELECT id,account_id AS "accountId",name FROM free_drive_mounts WHERE owner=$1 ORDER BY name,id', [owner]),
      ]);
      return { accounts: accounts.rows, mounts: mounts.rows };
    },
    async savePairing(owner: string, id: string, secret: string) {
      await pool.query('DELETE FROM free_drive_pairings WHERE expires_at <= now()');
      await pool.query('INSERT INTO free_drive_pairings (id,owner,request_secret) VALUES ($1,$2,$3)', [id, owner, secret]);
    },
    async pairingSecret(owner: string, id: string) {
      const { rows } = await pool.query<{ request_secret: string }>(
        'SELECT request_secret FROM free_drive_pairings WHERE owner=$1 AND id=$2 AND expires_at > now()', [owner, id]);
      return rows[0]?.request_secret;
    },
    async cancelPairing(owner: string, id: string) {
      await pool.query(`
        WITH removed AS (DELETE FROM free_drive_pairings WHERE owner=$1 AND id=$2 RETURNING *)
        INSERT INTO free_drive_retired(grant_id,owner,request_secret)
        SELECT id,owner,request_secret FROM removed ON CONFLICT(grant_id) DO NOTHING`, [owner, id]);
    },
    async finishPairing(owner: string, claim: DrivePairingClaim) {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const { rows: [pair] } = await connection.query<{ request_secret: string }>(
          'DELETE FROM free_drive_pairings WHERE owner=$1 AND id=$2 RETURNING request_secret', [owner, claim.id]);
        if (pair) {
          // Serializes two concurrent grants for the same Google account while preserving its mounts.
          await connection.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [owner, claim.subject]);
          await connection.query(`
            INSERT INTO free_drive_retired(grant_id,owner,request_secret)
            SELECT grant_id,owner,request_secret FROM free_drive_accounts WHERE owner=$1 AND subject=$2
            ON CONFLICT (grant_id) DO NOTHING`, [owner, claim.subject]);
          await connection.query(`
            INSERT INTO free_drive_accounts (owner,id,subject,email,grant_id,request_secret)
            VALUES ($1,$2,$3,$4,$5,$6)
            ON CONFLICT(owner,subject) DO UPDATE SET email=EXCLUDED.email, grant_id=EXCLUDED.grant_id,
              request_secret=EXCLUDED.request_secret`, [owner, randomUUID(), claim.subject, claim.email, claim.id, pair.request_secret]);
        }
        await connection.query('COMMIT');
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
    async retired(owner: string) {
      const { rows } = await pool.query<Grant>('SELECT grant_id,request_secret FROM free_drive_retired WHERE owner=$1 LIMIT 20', [owner]);
      return rows;
    },
    async retireComplete(id: string) {
      await pool.query('DELETE FROM free_drive_retired WHERE grant_id=$1', [id]);
    },
    async account(owner: string, accountId: string) {
      const { rows } = await pool.query<Grant>('SELECT grant_id,request_secret FROM free_drive_accounts WHERE owner=$1 AND id=$2', [owner, accountId]);
      return rows[0];
    },
    async removeAccount(owner: string, accountId: string) {
      await pool.query(`
        WITH removed AS (DELETE FROM free_drive_accounts WHERE owner=$1 AND id=$2 RETURNING *)
        INSERT INTO free_drive_retired(grant_id,owner,request_secret)
        SELECT grant_id,owner,request_secret FROM removed ON CONFLICT(grant_id) DO NOTHING`, [owner, accountId]);
    },
    async attach(owner: string, accountId: string, folder: { id: string; resourceKey: string | null; name: string }) {
      await pool.query(`
        INSERT INTO free_drive_mounts (owner,id,account_id,folder_id,resource_key,name)
        SELECT $1,$2,$3,$4,$5,$6 FROM free_drive_accounts WHERE owner=$1 AND id=$3
        ON CONFLICT(owner,account_id,folder_id) DO UPDATE
        SET name=EXCLUDED.name,resource_key=COALESCE(EXCLUDED.resource_key,free_drive_mounts.resource_key)`,
      [owner, randomUUID(), accountId, folder.id, folder.resourceKey, folder.name]);
    },
    async removeMount(owner: string, mountId: string) {
      await pool.query('DELETE FROM free_drive_mounts WHERE owner=$1 AND id=$2', [owner, mountId]);
    },
    async mount(owner: string, mountId: string) {
      const { rows } = await pool.query<MountedFolder>(`
        SELECT mount.folder_id,mount.resource_key,account.grant_id,account.request_secret
        FROM free_drive_mounts AS mount
        JOIN free_drive_accounts AS account ON account.owner=mount.owner AND account.id=mount.account_id
        WHERE mount.owner=$1 AND mount.id=$2`, [owner, mountId]);
      return rows[0];
    },
  };
}
