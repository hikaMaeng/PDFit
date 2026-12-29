import type { Pool } from 'pg';
import { USER_TABLE } from '../auth/config.js';

export const sharingControlTables = ['pdfit_shared_objects', 'pdfit_book_grants'];

export async function initializeBookSharingControl(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pdfit_shared_objects (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      digest text UNIQUE NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
      size bigint NOT NULL CHECK (size > 0)
    );
    CREATE TABLE IF NOT EXISTS pdfit_book_grants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      book_id uuid NOT NULL REFERENCES pdfit_shared_objects(id),
      sender uuid NOT NULL REFERENCES ${USER_TABLE}(id) ON DELETE CASCADE,
      recipient uuid NOT NULL REFERENCES ${USER_TABLE}(id) ON DELETE CASCADE,
      name text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (sender <> recipient)
    );
    ALTER TABLE pdfit_book_grants ADD COLUMN IF NOT EXISTS source_id uuid;
    ALTER TABLE pdfit_book_grants ADD COLUMN IF NOT EXISTS source_stamp text;
    ALTER TABLE pdfit_book_grants ADD COLUMN IF NOT EXISTS live_book_id uuid REFERENCES pdfit_shared_objects(id);
    ALTER TABLE pdfit_book_grants DROP CONSTRAINT IF EXISTS pdfit_book_grants_sender_recipient_book_id_key;
    CREATE UNIQUE INDEX IF NOT EXISTS pdfit_book_grants_legacy
      ON pdfit_book_grants (sender, recipient, book_id) WHERE source_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS pdfit_book_grants_source
      ON pdfit_book_grants (sender, recipient, source_id) WHERE source_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS pdfit_book_grants_recipient ON pdfit_book_grants (recipient, book_id);
    CREATE INDEX IF NOT EXISTS pdfit_book_grants_book ON pdfit_book_grants (book_id);
    CREATE INDEX IF NOT EXISTS pdfit_book_grants_live_book ON pdfit_book_grants (live_book_id);
    CREATE INDEX IF NOT EXISTS pdfit_book_grants_sender ON pdfit_book_grants (sender, created_at DESC, id);
  `);
}

export async function initializeBookSharingAccount(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS book_sharing_sources (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      folder text NOT NULL,
      filename text NOT NULL,
      UNIQUE (folder, filename),
      FOREIGN KEY (folder, filename) REFERENCES books (folder, filename)
        ON UPDATE CASCADE ON DELETE CASCADE
    );
    CREATE OR REPLACE FUNCTION forget_unavailable_book_sharing_source() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      -- Pending deletes can roll back. The foreign key retires this source on confirmation.
      DELETE FROM book_sharing_sources WHERE (folder, filename) = (NEW.folder, NEW.filename)
        AND NOT EXISTS (SELECT FROM library_file_operations o WHERE o.source_folder=NEW.folder
          AND o.source_filename=NEW.filename AND o.destination_folder IS NULL);
      RETURN NEW;
    END;
    $$;
    CREATE OR REPLACE TRIGGER forget_unavailable_book_sharing_source
      AFTER UPDATE OF available ON books FOR EACH ROW
      WHEN (OLD.available AND NOT NEW.available)
      EXECUTE FUNCTION forget_unavailable_book_sharing_source();
    CREATE TABLE IF NOT EXISTS book_sharing_library (
      book_id uuid PRIMARY KEY,
      digest text UNIQUE NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
      page integer CHECK (page > 0),
      updated_at bigint,
      local_folder text,
      local_filename text,
      local_size bigint,
      local_modified_at text,
      CHECK ((local_folder IS NULL) = (local_filename IS NULL)),
      FOREIGN KEY (local_folder, local_filename) REFERENCES books (folder, filename)
        ON UPDATE CASCADE ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS book_sharing_library_local ON book_sharing_library (local_folder, local_filename);
    CREATE TABLE IF NOT EXISTS book_sharing_copies (
      grant_id uuid PRIMARY KEY,
      book_id uuid NOT NULL,
      folder text,
      filename text,
      UNIQUE (folder, filename),
      CHECK ((folder IS NULL) = (filename IS NULL)),
      FOREIGN KEY (folder, filename) REFERENCES books (folder, filename)
        ON UPDATE CASCADE ON DELETE SET NULL
    );
  `);
}
