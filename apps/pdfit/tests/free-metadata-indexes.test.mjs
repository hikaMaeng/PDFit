import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createFreeDriveStore } from '@pdfit/pdfit/server';
import { initializeBookSharingControl } from '../dist/server/book-sharing/schema.js';

const connectionString = process.env.FREE_DRIVE_TEST_DATABASE_URL;

test('Free Drive and sharing have full indexes starting with each referencing key', { skip: !connectionString }, async () => {
  const schema = 'free_fk_' + randomUUID().replaceAll('-', '');
  const db = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  try {
    await db.query('CREATE SCHEMA ' + schema);
    await db.query(`
      CREATE TABLE tags(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text UNIQUE);
      CREATE TABLE schema_migrations(id text PRIMARY KEY);
      CREATE TABLE pdfit_auth_user(id uuid PRIMARY KEY);
    `);
    const drive = createFreeDriveStore(db);
    for (let pass = 0; pass < 2; pass++) {
      await drive.ensureSchema();
      await initializeBookSharingControl(db);
    }
    const { rows } = await db.query(`
      SELECT conrelid::regclass::text AS child, conname FROM pg_constraint fk
      WHERE contype = 'f' AND conrelid IN ('free_drive_book_details'::regclass, 'pdfit_book_grants'::regclass)
        AND NOT EXISTS (
          SELECT 1 FROM pg_index i
          WHERE i.indrelid = fk.conrelid AND i.indisvalid AND i.indpred IS NULL
            AND i.indnkeyatts >= cardinality(fk.conkey)
            AND i.indkey[0:cardinality(fk.conkey)-1] = fk.conkey
        )
    `);
    assert.deepEqual(rows, []);
  } finally {
    try { await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
    finally { await db.end(); }
  }
});
