import type { Pool } from 'pg';
import type { RegistrationScanStore } from '../../shared/index.js';
import { thumbnailSourceStamp } from '../thumbnails/thumbnailStore.js';

// Enqueue in the same transaction as registration. Existing books and metadata-only
// rows must not cause a library-wide scan when the schema is installed.
export const registrationScanSchema = `
  CREATE TABLE IF NOT EXISTS book_registration_scans (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    folder TEXT NOT NULL, filename TEXT NOT NULL,
    size BIGINT NOT NULL, modified_at TEXT NOT NULL,
    next_page INTEGER NOT NULL DEFAULT 1,
    UNIQUE (folder, filename),
    FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  CREATE OR REPLACE FUNCTION enqueue_registration_scan() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF TG_OP = 'UPDATE' AND OLD.size > 0 THEN RETURN NEW; END IF;
    INSERT INTO book_registration_scans (folder, filename, size, modified_at)
      VALUES (NEW.folder, NEW.filename, NEW.size, NEW.modified_at)
      ON CONFLICT (folder, filename) DO NOTHING;
    RETURN NEW;
  END;
  $$;
  CREATE OR REPLACE TRIGGER books_enqueue_registration_scan
    AFTER INSERT OR UPDATE OF size ON books FOR EACH ROW
    WHEN (NEW.size > 0 AND NEW.registered_at IS NOT NULL)
    EXECUTE FUNCTION enqueue_registration_scan();
`;

export function createRegistrationScanStore(db: Pool): RegistrationScanStore {
  return {
    async next() {
      const { rows: [row] } = await db.query(`
        SELECT id, folder, filename, size, modified_at, next_page
        FROM book_registration_scans WHERE retry_after IS NULL OR retry_after <= clock_timestamp() ORDER BY id LIMIT 1
      `);
      return row && {
        id: row.id, folder: row.folder, filename: row.filename, nextPage: row.next_page,
        stamp: thumbnailSourceStamp(Date.parse(row.modified_at), Number(row.size)),
      };
    },
    async claim({ id, folder, filename }, page, token) {
      // Advance once the page attempt settles, including unreadable pages.
      const result = await db.query(`
        UPDATE book_registration_scans SET next_page=next_page+1, last_failure=NULL, retry_after=NULL
        WHERE id=$1 AND folder=$2 AND filename=$3 AND next_page=$4
          AND ($5::uuid IS NULL OR EXISTS (
            SELECT 1 FROM reader_ocr_runs WHERE folder=$2 AND filename=$3 AND token=$5
              AND NOT cancel_requested AND expires_at>clock_timestamp() FOR SHARE
          ))
      `, [id, folder, filename, page, token ?? null]);
      return result.rowCount === 1;
    },
    async defer({ id, folder, filename }, reason) {
      await db.query(`UPDATE book_registration_scans SET retry_after=clock_timestamp()+interval '1 minute', last_failure=$4
        WHERE id=$1 AND folder=$2 AND filename=$3`, [id, folder, filename, reason]);
    },
    async finish({ id, folder, filename }) {
      await db.query('DELETE FROM book_registration_scans WHERE id = $1 AND folder = $2 AND filename = $3',
        [id, folder, filename]);
    },
  };
}
