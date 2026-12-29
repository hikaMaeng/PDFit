import { recordPdfSource } from './pdfSources.js';
import { lstat, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import type { PageEditJournal, PageEditJournalEntry } from '../pdf-page-edit/journal.js';
import { remapLegacyChunks } from './pdfChunks.js';
import { updatePdfPageEdit } from './pdfPageEdit.js';

export const pdfPageEditSchema = `
  CREATE TABLE IF NOT EXISTS pdf_page_edit_pending (
    folder TEXT NOT NULL, filename TEXT NOT NULL, entry JSONB NOT NULL,
    PRIMARY KEY (folder, filename)
  );
  CREATE TABLE IF NOT EXISTS pdf_page_edit_versions (
    folder TEXT NOT NULL, filename TEXT NOT NULL, revision TEXT NOT NULL,
    PRIMARY KEY (folder, filename),
    FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS pdf_page_edit_clip_gc (image_path TEXT PRIMARY KEY);
`;

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

export function createPdfPageEditJournal(db: Pool, bookmarkAssetRoot: string, transaction: <T>(work: (client: PoolClient) => Promise<T>) => Promise<T>): PageEditJournal {
  const assetRoot = path.resolve(bookmarkAssetRoot);
  return {
    async pending({ folder, filename }) {
      const { rows } = await db.query<{ entry: PageEditJournalEntry }>(
        'SELECT entry FROM pdf_page_edit_pending WHERE (folder, filename) = ($1, $2)', [folder, filename]);
      return rows[0]?.entry ?? null;
    },
    async list() {
      const { rows } = await db.query<{ entry: PageEditJournalEntry }>('SELECT entry FROM pdf_page_edit_pending');
      return rows.map(({ entry }) => entry);
    },
    async requiresRevision({ folder, filename }) {
      return Boolean((await db.query('SELECT 1 FROM pdf_page_edit_versions WHERE (folder, filename) = ($1, $2)', [folder, filename])).rowCount);
    },
    async begin(entry) {
      await db.query('INSERT INTO pdf_page_edit_pending(folder, filename, entry) VALUES ($1,$2,$3)',
        [entry.book.folder, entry.book.filename, JSON.stringify(entry)]);
    },
    async discard({ book, staged }) {
      await db.query(`DELETE FROM pdf_page_edit_pending WHERE (folder, filename) = ($1,$2) AND entry->>'staged' = $3`,
        [book.folder, book.filename, staged]);
    },
    async complete({ book, previous, change, staged, viewerHost, digest, nextRevision }, published) {
      const key = [book.folder, book.filename];
      const revision = nextRevision ?? published.revision;
      await transaction(async (client) => {
        const pending = await client.query(`SELECT 1 FROM pdf_page_edit_pending
          WHERE (folder, filename) = ($1,$2) AND entry->>'staged' = $3 FOR UPDATE`, [...key, staged]);
        if (!pending.rowCount) return;
        await updatePdfPageEdit(client, { ...book, size: published.size, modified_at: published.modifiedAt }, previous, change, viewerHost);
        await remapLegacyChunks(client, book, previous, published, change);
        await client.query(`INSERT INTO pdf_page_edit_versions(folder, filename, revision) VALUES ($1,$2,$3)
          ON CONFLICT (folder, filename) DO UPDATE SET revision = EXCLUDED.revision`, [...key, revision]);
        await recordPdfSource(client, book, revision, digest, published.identity);
        await client.query('DELETE FROM pdf_page_edit_pending WHERE (folder, filename) = ($1,$2)', key);
      });
    },
    async cleanAssets() {
      const { rows } = await db.query<{ image_path: string }>('SELECT image_path FROM pdf_page_edit_clip_gc ORDER BY image_path LIMIT 256');
      for (const { image_path } of rows) {
        // Generated clip captures have a private UUID directory. Only remove the named asset.
        if (/^[a-f0-9-]{36}\/[\w.-]+$/i.test(image_path) && !image_path.endsWith('/..') && !image_path.endsWith('/.')) {
          const asset = path.join(assetRoot, image_path);
          const parent = path.dirname(asset);
          try {
            if ((await lstat(parent)).isDirectory()) {
              await unlink(asset).catch((error: unknown) => { if (!missing(error)) throw error; });
              await rmdir(parent).catch((error: NodeJS.ErrnoException) => {
                if (!missing(error) && error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
              });
            }
          } catch (error) {
            if (!missing(error)) throw error;
          }
        } else {
          // Legacy paths are not generated UUID captures. Retain their cleanup record.
          continue;
        }
        await db.query('DELETE FROM pdf_page_edit_clip_gc WHERE image_path = $1', [image_path]);
      }
    },
  };
}
