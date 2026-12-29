import type { Pool } from 'pg';
import { createFilesystemService, createLibraryVolumeGuard } from '@pdfit/pdfit/server';
import type { AccountScopeLease } from '../accounts/index.js';
import { BookSharingError, fingerprintPdf } from './files.js';

export interface ShareSourceReference {
  sender: string;
  name: string;
  digest: string;
  size: number;
  sourceId: string | null;
  stamp: string | null;
}

export interface ShareSourceState {
  sourceId: string;
  name: string;
  stamp: string;
  parentGrant?: string;
}

export async function registerShareSource(pool: Pool, folder: string, filename: string): Promise<string> {
  const { rows: [source] } = await pool.query<{ id: string }>(`
    INSERT INTO book_sharing_sources (folder, filename)
    SELECT folder, filename FROM books WHERE (folder, filename) = ($1, $2) AND available
    ON CONFLICT (folder, filename) DO UPDATE SET folder = EXCLUDED.folder RETURNING id
  `, [folder, filename]);
  if (!source) throw new BookSharingError(404, 'BOOK_UNAVAILABLE');
  return source.id;
}

export function createShareSourceResolver(
  acquire: (account: string) => Promise<AccountScopeLease>, rootName: string,
) {
  // Reads for shared accounts share a disk guard across workspaces.
  const volume = createLibraryVolumeGuard();
  type Source = { id: string | null; folder: string; filename: string; parent: string | null };

  return async (grant: ShareSourceReference, synchronize = false): Promise<ShareSourceState | null> => {
    const lease = await acquire(grant.sender);
    try {
      const { pool, booksRoot } = lease.scope;
      const { rows } = await pool.query<Source>(`
        SELECT s.id, b.folder, b.filename, c.grant_id AS parent
        FROM books b
        LEFT JOIN book_sharing_sources s USING (folder, filename)
        LEFT JOIN book_sharing_copies c USING (folder, filename)
        WHERE (b.available OR EXISTS (SELECT FROM library_file_operations o
          WHERE o.source_folder=b.folder AND o.source_filename=b.filename AND o.destination_folder IS NULL))
        AND CASE WHEN $1::uuid IS NULL
          THEN b.filename = $2 AND b.size = $3 ELSE s.id = $1 END
        ORDER BY b.folder, b.filename
        LIMIT 2
      `, [grant.sourceId, grant.name, grant.size]);
      // An old share can be linked only when its original source can be identified unambiguously.
      if (rows.length !== 1) return null;
      const source = rows[0];
      // The grant follows the lifetime of the source, not its title or later edits.
      if (grant.sourceId && grant.stamp) {
        return { sourceId: grant.sourceId, name: grant.name, stamp: grant.stamp, parentGrant: source.parent ?? undefined };
      }
      if (!synchronize) return null;
      const disk = createFilesystemService(booksRoot, rootName, volume, true);
      const file = disk.getFilePath(source.folder, source.filename);
      try {
        const snapshot = await fingerprintPdf(disk, file, new AbortController().signal);
        if (snapshot.digest !== grant.digest) return null;
        const sourceId = grant.sourceId ?? await registerShareSource(pool, source.folder, source.filename);
        return { sourceId, name: grant.name, stamp: snapshot.stamp, parentGrant: source.parent ?? undefined };
      } catch (error) {
        if (error instanceof BookSharingError && [404, 409, 422].includes(error.status)) return null;
        if (error && typeof error === 'object' && 'code' in error &&
            ['ENOENT', 'ENOTDIR', 'ELOOP', 'missing'].includes(String(error.code))) return null;
        throw error;
      }
    } finally {
      lease.release();
    }
  };
}

export type ResolveShareSource = ReturnType<typeof createShareSourceResolver>;
