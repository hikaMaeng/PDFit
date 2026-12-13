import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import type { BookSharingState, SentBookShare, SharedBook, ShareSource } from '@pdfit/pdfit/common/protocol/book-sharing';
import { USER_TABLE } from '../auth/config.js';
import { BookSharingError, removeStagedPdf, sharedPdfPath } from './files.js';

type Sql = Pick<Pool, 'query'> | PoolClient;
export type SharedObject = SharedBook & { digest: string };
export type ShareMaterial = { name: string; digest: string; size: number; stage: string };

const readyGrants = `
  FROM pdfit_book_grants g
  JOIN pdfit_shared_objects o ON o.id = g.book_id
  JOIN pdfit_account_databases s ON s.account_id = g.sender::text AND s.state = 'ready'
`;

async function transaction<T>(pool: Pool, operation: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function selectShareBooks(pool: Pool, input: ShareSource) {
  const { rows } = input.kind === 'book'
    ? await pool.query<{ folder: string; filename: string }>(
      'SELECT folder, filename FROM books WHERE (folder, filename) = ($1, $2)', [input.folder, input.filename])
    : await pool.query<{ folder: string; filename: string }>(`
      SELECT b.folder, b.filename FROM tags t JOIN book_tags bt ON bt.tag_id = t.id
      JOIN books b ON (b.folder, b.filename) = (bt.folder, bt.filename)
      WHERE t.name = $1 ORDER BY b.folder, b.filename
    `, [input.tag]);
  return rows;
}

// Startup runs before the HTTP process. This also collects files left by an interrupted batch.
export async function cleanSharingStorage(control: Pool, root: string) {
  const entries = await readdir(root);
  const { rows } = await control.query<{ digest: string }>(`
    SELECT o.digest FROM pdfit_shared_objects o WHERE EXISTS (SELECT 1 FROM pdfit_book_grants g WHERE g.book_id = o.id)
  `);
  const referenced = new Set(rows.map(({ digest }) => digest + '.pdf'));
  for (const name of entries) {
    if (/^(?:[a-f0-9]{64}\.pdf|[a-f0-9-]{36}\.part)$/.test(name) && !referenced.has(name)) {
      await removeStagedPdf(path.join(root, name));
    }
  }
}

export function createBookShareStore(control: Pool) {
  async function recipientExists(recipient: string, db: Sql = control) {
    const found = await db.query(`
      SELECT 1 FROM ${USER_TABLE} u JOIN pdfit_account_databases a ON a.account_id = u.id::text
      WHERE u.id = $1 AND a.state = 'ready'
    `, [recipient]);
    return found.rowCount === 1;
  }

  return {
    recipientExists,

    async send(sender: string, recipient: string, materials: ShareMaterial[], publish: (file: ShareMaterial) => Promise<void>) {
      return transaction(control, async client => {
        if (!await recipientExists(recipient, client)) throw new BookSharingError(404, 'RECIPIENT_UNAVAILABLE');
        // A consistent digest order gives overlapping tag snapshots the same lock order.
        for (const book of materials.sort((a, b) => a.digest.localeCompare(b.digest))) {
          const { rows: [object] } = await client.query<{ id: string }>(`
            INSERT INTO pdfit_shared_objects (digest, size) VALUES ($1, $2)
            ON CONFLICT (digest) DO UPDATE SET size = EXCLUDED.size RETURNING id
          `, [book.digest, book.size]);
          await publish(book);
          await client.query(`
            INSERT INTO pdfit_book_grants (book_id, sender, recipient, name)
            VALUES ($1, $2, $3, $4) ON CONFLICT (sender, recipient, book_id) DO NOTHING
          `, [object.id, sender, recipient, book.name]);
        }
        return materials.length;
      });
    },

    async find(accountId: string, bookId: string): Promise<SharedObject | undefined> {
      const { rows: [book] } = await control.query<SharedObject>(`
        SELECT o.id, g.name, g.sender AS "from", o.digest ${readyGrants}
        WHERE g.recipient = $1 AND o.id = $2
        ORDER BY g.created_at, g.id LIMIT 1
      `, [accountId, bookId]);
      return book;
    },

    async list(accountId: string, pool: Pool): Promise<BookSharingState> {
      const [received, sent] = await Promise.all([
        control.query<SharedObject>(`
          SELECT DISTINCT ON (o.id) o.id, g.name, g.sender AS "from", o.digest ${readyGrants}
          WHERE g.recipient = $1 ORDER BY o.id, g.created_at, g.id
        `, [accountId]),
        control.query<SentBookShare>(`
          SELECT g.id, g.name, g.recipient FROM pdfit_book_grants g
          JOIN pdfit_account_databases r ON r.account_id = g.recipient::text AND r.state = 'ready'
          WHERE g.sender = $1 ORDER BY g.created_at DESC, g.id
        `, [accountId]),
      ]);
      await pool.query(`
        INSERT INTO book_sharing_library (book_id, digest)
        SELECT * FROM unnest($1::uuid[], $2::text[]) ON CONFLICT DO NOTHING
      `, [received.rows.map(({ id }) => id), received.rows.map(({ digest }) => digest)]);
      const { rows: owned } = await pool.query<{ book_id: string }>(`
        SELECT l.book_id FROM book_sharing_library l JOIN books b
          ON (l.local_folder, l.local_filename, l.local_size, l.local_modified_at)
           = (b.folder, b.filename, b.size, b.modified_at)
        WHERE l.book_id = ANY($1::uuid[])
      `, [received.rows.map(({ id }) => id)]);
      const existing = new Set(owned.map(({ book_id }) => book_id));
      const incoming = received.rows.filter(({ id }) => !existing.has(id))
        .map(({ id, name, from }) => ({ id, name, from }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { incoming, outgoing: sent.rows };
    },

    async revoke(accountId: string, grantId: string, root: string) {
      const { rows: [grant] } = await control.query<{ book_id: string }>(
        'DELETE FROM pdfit_book_grants WHERE sender = $1 AND id = $2 RETURNING book_id', [accountId, grantId],
      );
      if (!grant) return false;
      await transaction(control, async client => {
        const { rows: [book] } = await client.query<{ digest: string }>(
          'SELECT digest FROM pdfit_shared_objects WHERE id = $1 FOR UPDATE', [grant.book_id],
        );
        const remaining = await client.query('SELECT 1 FROM pdfit_book_grants WHERE book_id = $1 LIMIT 1', [grant.book_id]);
        if (book && !remaining.rowCount) await removeStagedPdf(sharedPdfPath(root, book.digest));
      }).catch(() => console.warn('[book sharing] Deferred unreferenced PDF cleanup.'));
      return true;
    },

    async couldMatch(accountId: string, size: number) {
      return (await control.query(`
        SELECT 1 ${readyGrants} WHERE g.recipient = $1 AND o.size = $2 LIMIT 1
      `, [accountId, size])).rowCount === 1;
    },

    async match(accountId: string, digest: string) {
      const { rows: [book] } = await control.query<{ id: string }>(`
        SELECT o.id ${readyGrants} WHERE g.recipient = $1 AND o.digest = $2 LIMIT 1
      `, [accountId, digest]);
      return book?.id;
    },
  };
}

export type BookShareStore = ReturnType<typeof createBookShareStore>;

export async function readSharedProgress(pool: Pool, book: SharedObject): Promise<number | null> {
  const { rows: [current] } = await pool.query<{ page: number | null }>(
    'SELECT page FROM book_sharing_library WHERE book_id = $1', [book.id],
  );
  return current?.page ?? null;
}

export async function saveSharedProgress(pool: Pool, book: SharedObject, page: number) {
  await transaction(pool, async client => {
    const { rows: [state] } = await client.query<{ local_folder: string | null; local_filename: string | null }>(`
      INSERT INTO book_sharing_library (book_id, digest, page, updated_at)
      VALUES ($1, $2, $3, EXTRACT(EPOCH FROM NOW())::bigint)
      ON CONFLICT (book_id) DO UPDATE SET page = EXCLUDED.page, updated_at = EXCLUDED.updated_at
      RETURNING local_folder, local_filename
    `, [book.id, book.digest, page]);
    if (state.local_folder !== null) {
      // Existing shared-reader tabs can still report after an upload has adopted the book.
      await client.query(`
        INSERT INTO reading_progress (folder, filename, page)
        SELECT b.folder, b.filename, $2
        FROM books b JOIN book_sharing_library l ON l.book_id = $1
          AND (b.folder, b.filename, b.size, b.modified_at) =
              (l.local_folder, l.local_filename, l.local_size, l.local_modified_at)
        ON CONFLICT (folder, filename) DO UPDATE SET page = EXCLUDED.page, updated_at = EXCLUDED.updated_at
      `, [book.id, page]);
    }
  });
}

export async function adoptSharedBook(
  pool: Pool, bookId: string, digest: string, local: { folder: string; filename: string; size: number; modified_at: string },
) {
  await transaction(pool, async client => {
    const { rows: [state] } = await client.query<{ page: number | null; updated_at: string | null }>(`
      INSERT INTO book_sharing_library (book_id, digest, local_folder, local_filename, local_size, local_modified_at)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (book_id) DO UPDATE SET local_folder = EXCLUDED.local_folder, local_filename = EXCLUDED.local_filename,
        local_size = EXCLUDED.local_size, local_modified_at = EXCLUDED.local_modified_at
      RETURNING page, updated_at
    `, [bookId, digest, local.folder, local.filename, local.size, local.modified_at]);
    if (state.page !== null) await client.query(`
      INSERT INTO reading_progress (folder, filename, page, updated_at) VALUES ($1, $2, $3, $4)
      ON CONFLICT (folder, filename) DO NOTHING
    `, [local.folder, local.filename, state.page, state.updated_at]);
  });
}
