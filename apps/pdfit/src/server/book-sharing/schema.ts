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
      CHECK (sender <> recipient),
      UNIQUE (sender, recipient, book_id)
    );
    CREATE INDEX IF NOT EXISTS pdfit_book_grants_recipient ON pdfit_book_grants (recipient, book_id);
    CREATE INDEX IF NOT EXISTS pdfit_book_grants_book ON pdfit_book_grants (book_id);
  `);
}

export async function initializeBookSharingAccount(pool: Pool) {
  await pool.query(`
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
  `);
}
