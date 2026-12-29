import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import type { AccountCleanup } from '../accounts/deletion.js';
import { removeStagedPdf, sharedPdfPath } from './files.js';

export function registerSharingCleanup(deletion: AccountCleanup<{ accountId: string; control: PoolClient }>, root: string) {
  deletion.register('book-sharing', async ({ accountId, control: client }) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('pdfit share participant'), hashtext($1))", [accountId]);
    // Keep the grants until this transaction can commit. A failed unlink must
    // leave a durable list of targets for the next attempt.
    const grants = await client.query<{ book_id: string; live_book_id: string | null }>(`
      DELETE FROM pdfit_book_grants WHERE sender=$1 OR recipient=$1 RETURNING book_id, live_book_id
    `, [accountId]);
    const ids = grants.rows.flatMap(row => row.live_book_id ? [row.book_id, row.live_book_id] : [row.book_id]);
    if (!ids.length) return { grants: 0, objects: 0 };
    // send() locks the same objects in digest order before publishing. Read
    // remaining references in a fresh statement after any waiting writer.
    await client.query('SELECT id FROM pdfit_shared_objects WHERE id=ANY($1::uuid[]) ORDER BY digest COLLATE "C" FOR UPDATE', [ids]);
    const unused = await client.query<{ digest: string }>(`
      DELETE FROM pdfit_shared_objects o WHERE o.id=ANY($1::uuid[])
      AND NOT EXISTS (SELECT FROM pdfit_book_grants g WHERE g.book_id=o.id OR g.live_book_id=o.id)
      RETURNING digest
    `, [ids]);
    if (unused.rows.length) {
      const resolved = await realpath(root).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (resolved && path.relative(root, resolved)) throw new Error('Redirected shared PDF directory');
    }
    for (const { digest } of unused.rows) {
      if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid shared PDF digest');
      await removeStagedPdf(sharedPdfPath(root, digest));
    }
    return { grants: grants.rows.length, objects: unused.rows.length };
  });
}
