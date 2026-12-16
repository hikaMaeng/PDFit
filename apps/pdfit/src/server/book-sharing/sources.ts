import type { Pool } from 'pg';
import { createFilesystemService, createLibraryVolumeGuard, localPdfRevision, localPdfStat } from '@pdfit/pdfit/server';
import type { AccountScopeLease } from '../accounts/index.js';
import { BookSharingError, fingerprintPdf, pdfShareStamp, removeStagedPdf } from './files.js';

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
  replacement?: { digest: string; size: number; stage: string };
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
  acquire: (account: string) => Promise<AccountScopeLease>, rootName: string, snapshots: string,
) {
  // Reads for shared accounts share a disk guard across workspaces.
  const volume = createLibraryVolumeGuard();
  type Source = { id: string | null; folder: string; filename: string; revision: string | null };

  return async (grant: ShareSourceReference, synchronize = false): Promise<ShareSourceState | null> => {
    const lease = await acquire(grant.sender);
    try {
      const { pool, booksRoot } = lease.scope;
      const { rows } = await pool.query<Source>(`
        SELECT s.id, b.folder, b.filename, edit.revision
        FROM books b
        LEFT JOIN book_sharing_sources s USING (folder, filename)
        LEFT JOIN pdf_page_edit_versions edit USING (folder, filename)
        WHERE b.available AND CASE WHEN $1::uuid IS NULL
          THEN b.filename = $2 AND b.size = $3 ELSE s.id = $1 END
        AND NOT EXISTS (SELECT 1 FROM pdf_page_edit_pending p WHERE (p.folder, p.filename) = (b.folder, b.filename))
        AND NOT EXISTS (SELECT 1 FROM library_file_operations j WHERE (b.folder, b.filename) IN
          ((j.source_folder, j.source_filename), (j.destination_folder, j.destination_filename)))
        ORDER BY b.folder, b.filename
        LIMIT 2
      `, [grant.sourceId, grant.name, grant.size]);
      // An old share can be linked only when its original source can be identified unambiguously.
      if (rows.length !== 1) return null;
      const source = rows[0];
      // The authorized snapshot stays immutable. Only the scheduler may link
      // a legacy grant or publish a changed PDFit page-edit revision.
      if (grant.sourceId && grant.stamp && (!source.revision || source.revision === grant.stamp.split(':', 1)[0])) {
        return { sourceId: grant.sourceId, name: source.filename, stamp: grant.stamp };
      }
      if (!synchronize) return null;
      const disk = createFilesystemService(booksRoot, rootName, volume, true);
      const file = disk.getFilePath(source.folder, source.filename);
      try {
        const stat = await localPdfStat(volume, file, disk.checkLocalPath);
        const stamp = pdfShareStamp(stat);
        if (grant.sourceId && stamp === grant.stamp) return { name: source.filename, sourceId: grant.sourceId, stamp };

        // Only a PDFit page-edit commit can publish new bytes to an existing grant.
        const revision = localPdfRevision(stat);
        const edited = Boolean(grant.sourceId && source.revision === revision && grant.stamp?.split(':', 1)[0] !== revision);
        const snapshot = await fingerprintPdf(disk, file, new AbortController().signal, edited ? snapshots : undefined);
        if (snapshot.stamp !== stamp || (!edited && snapshot.digest !== grant.digest)) {
          if (snapshot.stage) await removeStagedPdf(snapshot.stage);
          return null;
        }
        const sourceId = grant.sourceId ?? await registerShareSource(pool, source.folder, source.filename);
        return { sourceId, name: source.filename, stamp,
          ...(snapshot.stage && { replacement: { digest: snapshot.digest, size: snapshot.size, stage: snapshot.stage } }) };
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
