import type { Pool } from 'pg';
import { parseBookstoreLinks } from '../../common/protocol/bookstore-links/index.js';
import type { BookstoreLinkStore } from '../../shared/index.js';

// See apps/pdfit/docs/usage.md#bookstore-links for the registration and backfill rules.
export const bookstoreLinksSchema = `
  CREATE TABLE IF NOT EXISTS bookstore_links (
    filename TEXT PRIMARY KEY,
    matches JSONB NOT NULL DEFAULT '{}'::jsonb,
    ready_at TIMESTAMPTZ DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS bookstore_links_ready ON bookstore_links (ready_at, filename) WHERE ready_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS books_bookstore_filename ON books (filename) WHERE size > 0;
  CREATE TABLE IF NOT EXISTS bookstore_link_overrides (
    folder TEXT NOT NULL,
    filename TEXT NOT NULL,
    matches JSONB NOT NULL,
    PRIMARY KEY (folder, filename),
    FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  CREATE OR REPLACE FUNCTION enqueue_bookstore_links() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.size > 0 THEN
      IF TG_OP = 'UPDATE' THEN
        IF OLD.size > 0 AND OLD.filename = NEW.filename THEN RETURN NEW; END IF;
      END IF;
      INSERT INTO bookstore_links (filename) VALUES (NEW.filename) ON CONFLICT DO NOTHING;
    END IF;
    RETURN NEW;
  END;
  $$;
  CREATE OR REPLACE TRIGGER books_enqueue_bookstore_links
    AFTER INSERT OR UPDATE OF size, filename ON books
    FOR EACH ROW EXECUTE FUNCTION enqueue_bookstore_links();
`;

export function createPostgresBookstoreLinks(db: Pool): BookstoreLinkStore {
  const indexedFilename = 'EXISTS (SELECT 1 FROM books WHERE books.filename = bookstore_links.filename AND size > 0)';
  const store: BookstoreLinkStore = {
    async read(book, enqueue) {
      const key = [book.folder, book.filename];
      if (enqueue) {
        await db.query(`
          INSERT INTO bookstore_links (filename)
          SELECT filename FROM books WHERE (folder, filename) = ($1, $2) AND size > 0
          ON CONFLICT DO NOTHING
        `, key);
      }
      const { rows: [row] } = await db.query(`
        SELECT COALESCE(links.matches, '{}'::jsonb) || COALESCE(overrides.matches, '{}'::jsonb) AS matches,
          COALESCE(links.ready_at <= now(), false) AS polling,
          ARRAY(SELECT key FROM jsonb_each(overrides.matches) WHERE value = 'null'::jsonb) AS cleared
        FROM books LEFT JOIN bookstore_links links USING (filename)
        LEFT JOIN bookstore_link_overrides overrides ON (books.folder, books.filename) = (overrides.folder, overrides.filename)
        WHERE (books.folder, books.filename) = ($1, $2) AND books.size > 0
      `, key);
      return parseBookstoreLinks(row) ?? null;
    },
    async update(book, changes) {
      await db.query(`
        INSERT INTO bookstore_link_overrides (folder, filename, matches)
        SELECT folder, filename, $3::jsonb FROM books WHERE (folder, filename) = ($1, $2) AND size > 0
        ON CONFLICT (folder, filename) DO UPDATE SET matches = bookstore_link_overrides.matches || EXCLUDED.matches
      `, [book.folder, book.filename, JSON.stringify(changes)]);
      return store.read(book, false);
    },
    async ready(limit) {
      const { rows } = await db.query(`
        SELECT filename FROM bookstore_links WHERE ready_at <= now() AND ${indexedFilename}
        ORDER BY ready_at, filename LIMIT $1
      `, [limit]);
      return rows.map((row) => String(row.filename));
    },
    async prepare(filename) {
      const { rows: [row] } = await db.query(`
        SELECT matches FROM bookstore_links WHERE filename = $1 AND ready_at <= now() AND ${indexedFilename}
      `, [filename]);
      return row?.matches ?? null;
    },
    async settle(filename, matches) {
      // JSON null records a checked store with no match. An absent key is still retryable.
      await db.query(`
        UPDATE bookstore_links SET matches = matches || $2::jsonb,
          ready_at = CASE WHEN (matches || $2::jsonb) ?& ARRAY['yes24', 'kyobo']
            THEN NULL ELSE now() + interval '5 minutes' END
        WHERE filename = $1
      `, [filename, JSON.stringify(matches)]);
    },
  };
  return store;
}
