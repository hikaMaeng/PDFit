import type { BookRecord } from '@pdfit/pdfit/shared';
import type { PostgresMetadataStore } from '@pdfit/pdfit/server/postgres';
import type { createPdfitCommonRouterAssembly } from '@pdfit/pdfit/server';
import type { AccountScope } from '../accounts/index.js';
import { fingerprintPdf } from './files.js';
import { adoptSharedBook, type BookShareStore } from './store.js';

type Filesystem = ReturnType<typeof createPdfitCommonRouterAssembly>['filesystem'];

export function createSharedBookUpload(scope: AccountScope, fs: Filesystem, metadata: PostgresMetadataStore, store: BookShareStore) {
  const { pool, accountId } = scope;
  return async (stage: string, local: BookRecord, persist: () => Promise<BookRecord>): Promise<BookRecord | null> => {
    const tracked = await pool.query('SELECT 1 FROM book_sharing_library WHERE local_size = $1 LIMIT 1', [local.size]);
    if (!tracked.rowCount && !await store.couldMatch(accountId, local.size)) return persist();

    const signal = new AbortController().signal;
    const { digest } = await fingerprintPdf(fs, stage, signal);
    const { rows: [existing] } = await pool.query<{ book_id: string; local_folder: string | null; local_filename: string | null }>(
      'SELECT book_id, local_folder, local_filename FROM book_sharing_library WHERE digest = $1', [digest],
    );
    const bookId = existing?.local_folder ? existing.book_id : await store.match(accountId, digest);
    if (!bookId) return persist();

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

    const saved = await persist();
    await metadata.syncBooks([saved]);
    await adoptSharedBook(pool, bookId, digest, saved);
    return saved;
  };
}
