import { inTransaction } from '../postgres/transaction.js';

import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { DriveAccount, DriveFolderPage, DriveMount, DrivePairingClaim } from '../../common/protocol/free-drive/index.js';
import { DriveRouteError, type IndexedDriveEntry } from './drive.js';
import { driveBookDetailsSchema, freeDriveTagNames } from './bookDetails.js';

export interface Grant {
  grant_id: string;
  request_secret: string;
}

export interface MountedFolder extends Grant {
  folder_id: string;
  resource_key: string | null;
  indexed: boolean;
  catalog_revision: string;
}

const entryColumns = 'id,name,kind,parent_id AS "parentId",resource_key AS "resourceKey",size::double precision,modified_at AS "modifiedAt",loaded';
const subtree = `
  WITH RECURSIVE subtree(id) AS (
    SELECT $3::text
    UNION
    SELECT entry.id FROM free_drive_entries entry JOIN subtree ON entry.parent_id=subtree.id
    WHERE entry.owner=$1 AND entry.mount_id=$2
  )`;
const mountQuery = `
  SELECT mount.folder_id,mount.resource_key,mount.indexed,mount.catalog_revision,account.grant_id,account.request_secret
  FROM free_drive_mounts AS mount
  JOIN free_drive_accounts AS account ON account.owner=mount.owner AND account.id=mount.account_id
  WHERE mount.owner=$1 AND mount.id=$2`;

export function createFreeDriveStore(pool: Pool) {
  function catalog(connection: PoolClient, owner: string, mountId: string, mount: MountedFolder) {
    return {
      async save(entries: IndexedDriveEntry[], replaceId?: string) {
        await connection.query(`
          INSERT INTO free_drive_entries AS current
          (owner,mount_id,id,parent_id,name,kind,resource_key,size,modified_at,loaded)
          SELECT $1,$2,id,"parentId",name,kind,"resourceKey",size,"modifiedAt",COALESCE(loaded,false)
          FROM jsonb_to_recordset($3::jsonb)
            AS source(id text,"parentId" text,name text,kind text,"resourceKey" text,size bigint,"modifiedAt" text,loaded boolean)
          ON CONFLICT (owner,mount_id,id) DO UPDATE SET
            parent_id=EXCLUDED.parent_id, name=EXCLUDED.name, kind=EXCLUDED.kind,
            resource_key=COALESCE(EXCLUDED.resource_key,current.resource_key),
            size=EXCLUDED.size, modified_at=EXCLUDED.modified_at, loaded=current.loaded OR EXCLUDED.loaded`,
        [owner, mountId, JSON.stringify(entries)]);
        if (replaceId) {
          await connection.query(subtree + `
            DELETE FROM free_drive_entries WHERE owner=$1 AND mount_id=$2
            AND id IN (SELECT id FROM subtree) AND NOT (id = ANY($4::text[]))`,
          [owner, mountId, replaceId, entries.map((entry) => entry.id)]);
        }
        const root = entries.find((entry) => entry.id === mount.folder_id);
        if (root) {
          await connection.query(`
            UPDATE free_drive_mounts SET name=$3,indexed=indexed OR $4,resource_key=COALESCE($5,resource_key)
            WHERE owner=$1 AND id=$2`, [owner, mountId, root.name, Boolean(root.loaded && replaceId === root.id), root.resourceKey]);
        }
      },
      async forget(id: string, recursive: boolean) {
        await connection.query(recursive
          ? subtree + ` DELETE FROM free_drive_entries WHERE owner=$1 AND mount_id=$2 AND id IN (SELECT id FROM subtree)`
          : 'DELETE FROM free_drive_entries WHERE owner=$1 AND mount_id=$2 AND id=$3', [owner, mountId, id]);
      },
      async entry(entryId: string) {
        const { rows } = await connection.query<IndexedDriveEntry>(
          `SELECT ${entryColumns} FROM free_drive_entries WHERE owner=$1 AND mount_id=$2 AND id=$3`, [owner, mountId, entryId]);
        return rows[0];
      },
    };
  }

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
        ALTER TABLE free_drive_mounts ADD COLUMN IF NOT EXISTS catalog_revision bigint NOT NULL DEFAULT 0;
        ALTER TABLE free_drive_mounts ADD COLUMN IF NOT EXISTS indexed boolean NOT NULL DEFAULT false;
        CREATE TABLE IF NOT EXISTS free_drive_entries (
          owner text NOT NULL,
          mount_id uuid NOT NULL,
          id text NOT NULL,
          parent_id text,
          name text NOT NULL,
          kind text NOT NULL CHECK (kind IN ('folder','pdf')),
          resource_key text,
          size bigint,
          modified_at text,
          loaded boolean NOT NULL DEFAULT false,
          PRIMARY KEY(owner,mount_id,id),
          FOREIGN KEY(owner,mount_id) REFERENCES free_drive_mounts(owner,id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS free_drive_entries_parent ON free_drive_entries (owner,mount_id,parent_id);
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
        ${driveBookDetailsSchema}
      `);
    },
    async state(owner: string) {
      const [accounts, mounts] = await Promise.all([
        pool.query<DriveAccount>('SELECT id,email FROM free_drive_accounts WHERE owner=$1 ORDER BY email,id', [owner]),
        pool.query<DriveMount>(`
          SELECT mount.id,mount.account_id AS "accountId",mount.name,mount.folder_id AS "rootFolderId",
            COALESCE((
              SELECT jsonb_agg(jsonb_build_object(
                'id',child.id,'name',child.name,'children',COALESCE((
                  SELECT jsonb_agg(jsonb_build_object('id',grandchild.id,'name',grandchild.name)
                    ORDER BY normalize(grandchild.name) COLLATE "C",grandchild.id)
                  FROM free_drive_entries grandchild
                  WHERE grandchild.owner=child.owner AND grandchild.mount_id=child.mount_id
                    AND grandchild.parent_id=child.id AND grandchild.kind='folder'
                ),'[]'::jsonb)
              ) ORDER BY normalize(child.name) COLLATE "C",child.id)
              FROM free_drive_entries child
              WHERE child.owner=mount.owner AND child.mount_id=mount.id
                AND child.parent_id=mount.folder_id AND child.kind='folder'
            ),'[]'::jsonb) AS folders
          FROM free_drive_mounts mount WHERE mount.owner=$1 ORDER BY mount.name,mount.id`, [owner]),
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
      await inTransaction(pool, async connection => {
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
      });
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
    async attach(owner: string, accountId: string, folder: { id: string; resourceKey: string | null },
      scan: (mount: MountedFolder) => Promise<IndexedDriveEntry[]>) {
      // A failed scan must never leave a half-mounted or visible folder.
      const { rows: [snapshot] } = await pool.query<MountedFolder & { mount_id: string | null }>(`
        SELECT m.id AS mount_id,a.grant_id,a.request_secret,$3::text AS folder_id,COALESCE($4,m.resource_key) AS resource_key,
               COALESCE(m.indexed,false) AS indexed,COALESCE(m.catalog_revision,0) AS catalog_revision
        FROM free_drive_accounts a LEFT JOIN free_drive_mounts m
          ON (m.owner,m.account_id,m.folder_id)=(a.owner,a.id,$3)
        WHERE a.owner=$1 AND a.id=$2`, [owner, accountId, folder.id, folder.resourceKey]);
      if (!snapshot) throw new DriveRouteError(404);
      const entries = snapshot.indexed ? undefined : await scan(snapshot);
      await inTransaction(pool, async connection => {
        const { rows: [attached] } = await connection.query<{ id: string }>(`
          INSERT INTO free_drive_mounts (owner,id,account_id,folder_id,resource_key,name)
          SELECT $1,$2,$3,$4,$5,$4 FROM free_drive_accounts WHERE owner=$1 AND id=$3
          ON CONFLICT(owner,account_id,folder_id) DO UPDATE
          SET resource_key=COALESCE(EXCLUDED.resource_key,free_drive_mounts.resource_key) RETURNING id`,
        [owner, randomUUID(), accountId, folder.id, folder.resourceKey]);
        if (!attached) throw new DriveRouteError(404);
        const { rows: [mount] } = await connection.query<MountedFolder>(mountQuery, [owner, attached.id]);
        if (mount.grant_id !== snapshot.grant_id || (snapshot.mount_id && snapshot.mount_id !== attached.id)) {
          throw new DriveRouteError(409);
        }
        if (!mount.indexed) {
          if (!entries || mount.resource_key !== snapshot.resource_key ||
              mount.catalog_revision !== snapshot.catalog_revision) throw new DriveRouteError(409);
          await catalog(connection, owner, attached.id, mount).save(entries, folder.id);
        }
      });
    },
    async removeMount(owner: string, mountId: string) {
      await pool.query('DELETE FROM free_drive_mounts WHERE owner=$1 AND id=$2', [owner, mountId]);
    },
    async mount(owner: string, mountId: string) {
      const { rows } = await pool.query<MountedFolder>(mountQuery, [owner, mountId]);
      return rows[0];
    },
    async folderPage(owner: string, mountId: string, folderId: string): Promise<DriveFolderPage | undefined> {
      const { rows: [row] } = await pool.query<Omit<DriveFolderPage, 'nextPageToken' | 'parentName'> & { parentName: string | null }>(`
        SELECT folder.name,folder.parent_id AS "parentId",parent.name AS "parentName",
          COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'id',child.id,'name',child.name,'kind',child.kind,'size',child.size,'modifiedAt',child.modified_at,
            'details',CASE WHEN child.kind='pdf' THEN jsonb_build_object(
              'favorite',COALESCE(details.favorite,false),'tags',${freeDriveTagNames('details.folder', 'details.filename')},
              'clipCount',(SELECT count(*) FROM free_drive_book_clips clip
                WHERE clip.folder=mount.owner || ':' || mount.account_id AND clip.filename=child.id)
            ) END,
            'pdfCount',CASE WHEN child.kind='folder' AND child.loaded THEN (
              SELECT count(*) FROM free_drive_entries pdf
              WHERE pdf.owner=child.owner AND pdf.mount_id=child.mount_id AND pdf.parent_id=child.id AND pdf.kind='pdf'
            ) END
          )) ORDER BY child.kind,child.name,child.id) FILTER (WHERE child.id IS NOT NULL),'[]'::jsonb) AS entries
        FROM free_drive_entries folder JOIN free_drive_mounts mount ON (mount.owner,mount.id)=(folder.owner,folder.mount_id)
        LEFT JOIN free_drive_entries child
          ON child.owner=folder.owner AND child.mount_id=folder.mount_id AND child.parent_id=folder.id
        LEFT JOIN free_drive_book_details details
          ON details.folder=mount.owner || ':' || mount.account_id AND details.filename=child.id
        LEFT JOIN free_drive_entries parent
          ON parent.owner=folder.owner AND parent.mount_id=folder.mount_id AND parent.id=folder.parent_id
        WHERE folder.owner=$1 AND folder.mount_id=$2 AND folder.id=$3 AND folder.kind='folder' AND folder.loaded
        GROUP BY folder.name,folder.parent_id,parent.name`, [owner, mountId, folderId]);
      return row && { ...row, parentName: row.parentName ?? undefined, nextPageToken: null };
    },
    async entryPath(owner: string, mountId: string, entryId: string) {
      const { rows } = await pool.query<IndexedDriveEntry>(`
        WITH RECURSIVE ancestors AS (
          SELECT * FROM free_drive_entries WHERE owner=$1 AND mount_id=$2 AND id=$3
          UNION
          SELECT parent.* FROM free_drive_entries parent JOIN ancestors child ON child.parent_id=parent.id
          WHERE parent.owner=$1 AND parent.mount_id=$2
        ) SELECT ${entryColumns} FROM ancestors`, [owner, mountId, entryId]);
      return rows;
    },
    async updateCatalog<T>(owner: string, mountId: string,
      work: (mount: MountedFolder, index: ReturnType<typeof catalog>) => Promise<T>) {
      return inTransaction(pool, async connection => {
        const { rows: [mount] } = await connection.query<MountedFolder>(mountQuery + ' FOR UPDATE OF mount', [owner, mountId]);
        if (!mount) throw new DriveRouteError(404);
        const result = await work(mount, catalog(connection, owner, mountId, mount));
        await connection.query('UPDATE free_drive_mounts SET catalog_revision=catalog_revision+1 WHERE owner=$1 AND id=$2',
          [owner, mountId]);
        return result;
      });
    },
  };
}
