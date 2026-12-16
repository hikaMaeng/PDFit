import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { PostgresMetadataStore } from '../dist/server/postgres/index.js';

const connectionString = process.env.PDFIT_TEST_DATABASE_URL;

test('syncBooks skips identical snapshots after locking and repairs each changed field', { skip: !connectionString }, async () => {
  const schema = 'sync_' + randomUUID().replaceAll('-', '');
  const db = new pg.Pool({ connectionString, options: '-c search_path=' + schema + ',public' });
  try {
    await db.query('CREATE SCHEMA ' + schema);
    const store = new PostgresMetadataStore(db, '.');
    await store.ensureSchema();
    await db.query(`
      CREATE TABLE updates (filename text);
      CREATE FUNCTION log_sync_update() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO updates VALUES (NEW.filename);
        RETURN NEW;
      END $$;
      CREATE TRIGGER log_sync_update
        AFTER UPDATE OF available, size, modified_at, title_choseong, registered_at ON books
        FOR EACH ROW EXECUTE FUNCTION log_sync_update();
    `);
    const book = { folder: 'Test', filename: '한글.pdf', size: 7, modified_at: '2026-12-17T00:00:00Z' };
    const snapshot = async () => (await db.query(`
      SELECT available, size::int, modified_at, title_choseong, registered_at::text,
        (SELECT count(*)::int FROM updates) AS updates FROM books
    `)).rows[0];
    const syncTwice = async (row) => Promise.all([store.syncBooks([row]), store.syncBooks([row])]);
    await syncTwice(book);
    const first = await snapshot();
    assert.equal(first.updates, 0);
    assert.ok(first.registered_at && first.title_choseong);
    await store.syncBooks([book]);
    assert.deepEqual(await snapshot(), first);

    const resized = { ...book, size: 9 };
    await syncTwice(resized);
    assert.deepEqual(await snapshot(), { ...first, size: 9, updates: 1 });
    const modified = { ...resized, modified_at: '2026-12-17T01:00:00Z' };
    await store.syncBooks([modified]);
    const changed = { ...first, size: 9, modified_at: modified.modified_at, updates: 2 };
    assert.deepEqual(await snapshot(), changed);
    for (const assignment of ['available = false', 'title_choseong = NULL', 'registered_at = NULL']) {
      await db.query('UPDATE books SET ' + assignment);
      await syncTwice(modified);
      changed.updates += 2; // One deliberate change and one repair.
      if (assignment === 'registered_at = NULL') {
        changed.registered_at = (await snapshot()).registered_at;
        assert.ok(changed.registered_at);
      }
      assert.deepEqual(await snapshot(), changed);
    }

    await db.query(`INSERT INTO pdf_page_edit_pending VALUES ('Test', $1, '{}')`, [book.filename]);
    await store.syncBooks([book]);
    assert.deepEqual(await snapshot(), changed);
    await db.query(`DELETE FROM pdf_page_edit_pending`);
    await db.query(`INSERT INTO library_file_operations
      (id, source_folder, source_filename, destination_folder, destination_filename, size, modified_at)
      VALUES (gen_random_uuid(), 'Test', $1, 'Test', 'moving.pdf', 9, $2)`, [book.filename, modified.modified_at]);
    await store.syncBooks([book, { ...book, filename: 'moving.pdf' }]);
    assert.deepEqual(await snapshot(), changed);
    assert.equal((await db.query('SELECT 1 FROM books')).rowCount, 1);
  } finally {
    try { await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
    finally { await db.end(); }
  }
});
