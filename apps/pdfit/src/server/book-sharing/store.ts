import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import type { BookSharingState, SentBookShare, SharedBook, ShareSource, ShareRecipient } from '@pdfit/pdfit/common/protocol/book-sharing';
import { USER_TABLE } from '../auth/config.js';
import { BookSharingError, publishStagedPdf, removeStagedPdf, sharedPdfPath } from './files.js';
import type { ResolveShareSource, ShareSourceReference } from './sources.js';

type Sql = Pick<Pool, 'query'> | PoolClient;
export type SharedObject = SharedBook & { digest: string; versionId?: string };
export type ShareMaterial = { name: string; digest: string; size: number; stage: string; stamp?: string; sourceId?: string };
type ShareGrant = ShareSourceReference & { grantId: string; originalId: string; versionId: string; senderEmail: string };
const grantFields = `g.id AS "grantId", g.book_id AS "originalId", o.id AS "versionId",
  g.sender, u.email AS "senderEmail", g.name, o.digest, o.size::float8 AS size, g.source_id AS "sourceId", g.source_stamp AS stamp`;

const readyGrants = `
  FROM pdfit_book_grants g
  JOIN pdfit_shared_objects o ON o.id = COALESCE(g.live_book_id, g.book_id)
  JOIN pdfit_account_databases s ON s.account_id = g.sender::text AND s.state = 'ready'
  JOIN ${USER_TABLE} u ON u.id = g.sender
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
    SELECT o.digest FROM pdfit_shared_objects o WHERE EXISTS (
      SELECT 1 FROM pdfit_book_grants g WHERE COALESCE(g.live_book_id, g.book_id) = o.id
    )
  `);
  const referenced = new Set(rows.map(({ digest }) => digest + '.pdf'));
  for (const name of entries) {
    if (/^(?:[a-f0-9]{64}\.pdf|[a-f0-9-]{36}\.part)$/.test(name) && !referenced.has(name)) {
      await removeStagedPdf(path.join(root, name));
    }
  }
}

export function createBookShareStore(control: Pool, live?: { resolve: ResolveShareSource; root: string }) {
  async function active(grant: ShareGrant, synchronize = false): Promise<SharedObject | undefined> {
    const owner = { from: grant.sender, fromEmail: grant.senderEmail };
    if (!live) return { ...owner, id: grant.originalId, name: grant.name, size: grant.size, digest: grant.digest };
    const source = await live.resolve(grant, synchronize);
    if (!source) return undefined;
    const replacement = source.replacement;
    try {
      let versionId = grant.versionId;
      if (source.stamp !== grant.stamp || source.name !== grant.name || source.sourceId !== grant.sourceId) {
        const saved = await transaction(control, async client => {
          if (replacement && replacement.digest !== grant.digest) {
            const { rows: [object] } = await client.query<{ id: string }>(`
              INSERT INTO pdfit_shared_objects (digest, size) VALUES ($1, $2)
              ON CONFLICT (digest) DO UPDATE SET size = EXCLUDED.size RETURNING id
            `, [replacement.digest, replacement.size]);
            await publishStagedPdf(replacement.stage, live.root, replacement.digest);
            versionId = object.id;
          }
          return client.query(`
            UPDATE pdfit_book_grants SET name = $2, source_id = $3, source_stamp = $4, live_book_id = $5
            WHERE id = $1 AND source_id IS NOT DISTINCT FROM $6::uuid
              AND source_stamp IS NOT DISTINCT FROM $7::text
              AND NOT EXISTS (
                SELECT 1 FROM pdfit_book_grants linked WHERE linked.sender = pdfit_book_grants.sender
                  AND linked.recipient = pdfit_book_grants.recipient AND linked.source_id = $3 AND linked.id <> $1
              )
          `, [grant.grantId, source.name, source.sourceId, source.stamp, versionId, grant.sourceId, grant.stamp]);
        });
        if (!saved.rowCount) {
          const current = await control.query(`
            SELECT 1 FROM pdfit_book_grants WHERE id = $1 AND source_id = $2 AND source_stamp = $3
              AND COALESCE(live_book_id, book_id) = $4
          `, [grant.grantId, source.sourceId, source.stamp, versionId]);
          if (!current.rowCount) return undefined;
        }
      }
      return { ...owner, id: grant.grantId, name: source.name, size: replacement?.size ?? grant.size,
        digest: replacement?.digest ?? grant.digest, versionId };
    } finally {
      if (replacement) await removeStagedPdf(replacement.stage);
    }
  }

  async function received(accountId: string, bySender = false): Promise<SharedObject[]> {
    const { rows } = await control.query<ShareGrant>(`
      SELECT ${grantFields} ${readyGrants}
      WHERE g.recipient = $1 ORDER BY g.created_at, g.id
    `, [accountId]);
    const byVersion = new Map<string, SharedObject>();
    for (const grant of rows) {
      const book = await active(grant).catch((error: unknown) => {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'LIBRARY_OFFLINE') return undefined;
        throw error;
      });
      if (book) {
        const key = bySender ? book.from + ':' + book.digest : book.digest;
        if (!byVersion.has(key)) byVersion.set(key, book);
      }
    }
    return [...byVersion.values()];
  }

  async function recipientExists(recipient: string, db: Sql = control) {
    const found = await db.query(`
      SELECT 1 FROM ${USER_TABLE} u JOIN pdfit_account_databases a ON a.account_id = u.id::text
      WHERE u.id = $1 AND a.state = 'ready'
    `, [recipient]);
    return found.rowCount === 1;
  }

  return {
    recipientExists,
    async recipients(sender: string): Promise<ShareRecipient[]> {
      const { rows } = await control.query<ShareRecipient>(`
        SELECT u.id, u.email FROM ${USER_TABLE} u
        JOIN pdfit_account_databases a ON a.account_id = u.id::text AND a.state = 'ready'
        WHERE u.id <> $1 ORDER BY lower(u.email), u.id
      `, [sender]);
      return rows;
    },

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
            INSERT INTO pdfit_book_grants (book_id, sender, recipient, name, source_id, source_stamp)
            VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING
          `, [object.id, sender, recipient, book.name, book.sourceId ?? null, book.stamp ?? null]);
          if (book.sourceId) await client.query(`
            UPDATE pdfit_book_grants SET name = $4, source_id = $5, source_stamp = $6, live_book_id = $1
            WHERE sender = $2 AND recipient = $3 AND (source_id = $5 OR (source_id IS NULL AND book_id = $1))
              AND NOT EXISTS (SELECT 1 FROM pdfit_book_grants current
                WHERE current.sender = $2 AND current.recipient = $3 AND current.source_id = $5
                  AND pdfit_book_grants.source_id IS NULL)
          `, [object.id, sender, recipient, book.name, book.sourceId, book.stamp]);
        }
        return materials.length;
      });
    },

    async refreshIncoming(accountId: string) {
      if (!live) return;
      const { rows } = await control.query<ShareGrant>(`
        SELECT ${grantFields} ${readyGrants} WHERE g.recipient = $1
      `, [accountId]);
      for (const grant of rows) await active(grant, true);
    },

    async find(accountId: string, bookId: string): Promise<SharedObject | undefined> {
      const { rows } = await control.query<ShareGrant>(`
        SELECT ${grantFields} ${readyGrants}
        WHERE g.recipient = $1 AND (g.id = $2 OR g.book_id = $2)
        ORDER BY g.created_at, g.id
      `, [accountId, bookId]);
      for (const grant of rows) {
        const book = await active(grant);
        if (book) return { ...book, id: bookId };
      }
      return undefined;
    },

    async list(accountId: string, pool: Pool): Promise<BookSharingState> {
      const [books, sent] = await Promise.all([
        received(accountId, true),
        control.query<SentBookShare>(`
          SELECT g.id, g.name, g.recipient FROM pdfit_book_grants g
          JOIN pdfit_account_databases r ON r.account_id = g.recipient::text AND r.state = 'ready'
          WHERE g.sender = $1 ORDER BY g.created_at DESC, g.id
        `, [accountId]),
      ]);
      const versions = new Map(books.map(book => [book.versionId ?? book.id, book.digest]));
      await pool.query(`
        INSERT INTO book_sharing_library (book_id, digest)
        SELECT * FROM unnest($1::uuid[], $2::text[]) ON CONFLICT DO NOTHING
      `, [[...versions.keys()], [...versions.values()]]);
      const { rows: owned } = await pool.query<{ book_id: string }>(`
        SELECT l.book_id FROM book_sharing_library l JOIN books b
          ON (l.local_folder, l.local_filename, l.local_size, l.local_modified_at)
           = (b.folder, b.filename, b.size, b.modified_at)
        WHERE l.book_id = ANY($1::uuid[])
      `, [books.map(book => book.versionId ?? book.id)]);
      const existing = new Set(owned.map(({ book_id }) => book_id));
      const incoming = books.filter(book => !existing.has(book.versionId ?? book.id))
        .map(({ id, name, from, fromEmail, size, versionId }) => ({ id, name, from, fromEmail, size, ...(versionId && { versionId }) }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { incoming, outgoing: sent.rows };
    },

    async revoke(accountId: string, grantId: string, root: string) {
      const { rows: [grant] } = await control.query<{ book_id: string }>(
        'DELETE FROM pdfit_book_grants WHERE sender = $1 AND id = $2 RETURNING COALESCE(live_book_id, book_id) AS book_id', [accountId, grantId],
      );
      if (!grant) return false;
      await transaction(control, async client => {
        const { rows: [book] } = await client.query<{ digest: string }>(
          'SELECT digest FROM pdfit_shared_objects WHERE id = $1 FOR UPDATE', [grant.book_id],
        );
        const remaining = await client.query('SELECT 1 FROM pdfit_book_grants WHERE COALESCE(live_book_id, book_id) = $1 LIMIT 1', [grant.book_id]);
        if (book && !remaining.rowCount) await removeStagedPdf(sharedPdfPath(root, book.digest));
      }).catch(() => console.warn('[book sharing] Deferred unreferenced PDF cleanup.'));
      return true;
    },

    async couldMatch(accountId: string, size: number) {
      return (await control.query(`
        SELECT 1 ${readyGrants} WHERE g.recipient = $1 AND (o.size = $2 OR g.source_id IS NOT NULL) LIMIT 1
      `, [accountId, size])).rowCount === 1;
    },

    async match(accountId: string, digest: string) {
      if (live) {
        const book = (await received(accountId)).find(candidate => candidate.digest === digest);
        return book?.versionId ?? book?.id;
      }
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
    'SELECT page FROM book_sharing_library WHERE book_id = $1', [book.versionId ?? book.id],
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
    `, [book.versionId ?? book.id, book.digest, page]);
    if (state.local_folder !== null) {
      // Existing shared-reader tabs can still report after an upload has adopted the book.
      await client.query(`
        INSERT INTO reading_progress (folder, filename, page)
        SELECT b.folder, b.filename, $2
        FROM books b JOIN book_sharing_library l ON l.book_id = $1
          AND (b.folder, b.filename, b.size, b.modified_at) =
              (l.local_folder, l.local_filename, l.local_size, l.local_modified_at)
        ON CONFLICT (folder, filename) DO UPDATE SET page = EXCLUDED.page, updated_at = EXCLUDED.updated_at
      `, [book.versionId ?? book.id, page]);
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
