import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { parseBookIndex, type BookIndexStore } from '../../common/protocol/book-index/index.js';

export const bookIndexSchema = `
  CREATE TABLE IF NOT EXISTS book_indexes (
    folder TEXT NOT NULL,
    filename TEXT NOT NULL,
    revision UUID NOT NULL,
    payload JSONB NOT NULL,
    PRIMARY KEY (folder, filename),
    FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
`;

export function createPostgresBookIndex(db: Pool): BookIndexStore {
  return {
    async read({ folder, filename }) {
      const { rows } = await db.query(
        'SELECT revision, payload FROM book_indexes WHERE (folder, filename) = ($1, $2)',
        [folder, filename],
      );
      if (!rows[0]) return null;
      const index = parseBookIndex(rows[0].payload);
      if (!index) throw new Error('Stored book index is invalid.');
      return { index, revision: rows[0].revision };
    },
    async write({ folder, filename }, { index, expectedRevision }) {
      const revision = randomUUID();
      const values = [folder, filename, revision, JSON.stringify(index)];
      const result = expectedRevision === null
        ? await db.query(`
            INSERT INTO book_indexes (folder, filename, revision, payload)
            SELECT folder, filename, $3, $4
            FROM books WHERE (folder, filename) = ($1, $2)
            ON CONFLICT (folder, filename) DO NOTHING
          `, values).catch((error: unknown) => {
            // A concurrent file move or deletion may remove the parent after the SELECT.
            if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23503') return null;
            throw error;
          })
        : await db.query(`
            UPDATE book_indexes SET revision = $3, payload = $4
            WHERE (folder, filename) = ($1, $2) AND revision = $5
          `, [...values, expectedRevision]);
      return result?.rowCount === 1 ? { index, revision } : null;
    },
  };
}
