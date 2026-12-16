import type { BookRecord } from '@pdfit/pdfit/shared';
import type { PostgresMetadataStore } from '@pdfit/pdfit/server/postgres';
import type { createPdfitCommonRouterAssembly } from '@pdfit/pdfit/server';
import type { AccountScope } from '../accounts/index.js';
import { fingerprintPdf } from './files.js';
import { adoptSharedBook, transaction, type BookShareStore } from './store.js';

type Filesystem = ReturnType<typeof createPdfitCommonRouterAssembly>['filesystem'];

export function createSharedBookUpload(scope: AccountScope, fs: Filesystem, metadata: PostgresMetadataStore, store: BookShareStore) {
  const { pool, accountId } = scope;
  return async (stage: string, local: BookRecord, persist: () => Promise<BookRecord>): Promise<BookRecord | null> => {
    const tracked = await pool.query(`SELECT 1 FROM book_sharing_library WHERE local_size = $1
      UNION ALL SELECT 1 FROM book_sharing_copies WHERE (folder,filename)=($2,$3) LIMIT 1`,
    [local.size, local.folder, local.filename]);
    if (!tracked.rowCount && !await store.couldMatch(accountId, local.size)) return persist();

    const signal = new AbortController().signal;
    const { digest } = await fingerprintPdf(fs, stage, signal);
    const { rows: [existing] } = await pool.query<{ book_id: string; local_folder: string | null; local_filename: string | null }>(
      'SELECT book_id, local_folder, local_filename FROM book_sharing_library WHERE digest = $1', [digest],
    );
    const bookId = existing?.local_folder ? existing.book_id : await store.match(accountId, digest);
    async function saveOwned() {
      const saved = await persist();
      // An explicit upload replacing this path belongs to the recipient.
      await pool.query(`UPDATE book_sharing_copies SET folder=NULL, filename=NULL
        WHERE (folder,filename)=($1,$2)`, [saved.folder, saved.filename]);
      return saved;
    }
    if (!bookId) return saveOwned();

    // The upload pipeline serializes file mutations in this workspace. The foreign key
    // follows regular book moves, and the byte check detects an external replacement.
    if (existing?.local_folder && existing.local_filename) {
      const prior = await fingerprintPdf(fs, fs.getFilePath(existing.local_folder, existing.local_filename), signal)
        .catch((error: unknown) => {
          if (error instanceof Error && 'status' in error && [404, 422].includes(Number(error.status))) return null;
          throw error;
        });
      if (prior?.digest === digest) return null;
    }

    // Promote an unchanged copy in place so the entire metadata graph keeps its keys.
    const { rows: copies } = await pool.query<BookRecord & { grant_id: string }>(`
      SELECT c.grant_id, b.folder, b.filename, b.size::float8 AS size, b.modified_at
      FROM book_sharing_copies c JOIN books b USING(folder,filename)
      WHERE c.book_id=$1 AND b.available AND b.size=$2
      ORDER BY (b.folder=$3 AND b.filename=$4) DESC, c.grant_id
    `, [bookId, local.size, local.folder, local.filename]);
    for (const copy of copies) {
      const current = await fingerprintPdf(fs, fs.getFilePath(copy.folder, copy.filename), signal);
      if (current.digest !== digest) continue;
      await transaction(pool, async client => {
        const detached = await client.query(`UPDATE book_sharing_copies SET folder=NULL,filename=NULL
          WHERE grant_id=$1 AND (folder,filename)=($2,$3)`, [copy.grant_id, copy.folder, copy.filename]);
        if (!detached.rowCount) throw new Error('Shared copy moved during upload.');
        await client.query(`UPDATE book_sharing_library SET local_folder=$2,local_filename=$3,
          local_size=$4,local_modified_at=$5 WHERE book_id=$1`,
        [bookId, copy.folder, copy.filename, copy.size, copy.modified_at]);
      });
      return null;
    }

    const saved = await saveOwned();
    await metadata.syncBooks([saved]);
    await adoptSharedBook(pool, bookId, digest, saved);
    return saved;
  };
}
