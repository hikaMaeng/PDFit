import { createFreeDriveStore } from '../dist/server/free-drive/store.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { schemaPool } from './fixtures/schemaPool.mjs';
import { createPostgresMetadataStore } from '../dist/server/postgres/index.js';

const connectionString = process.env.PDFIT_TEST_DATABASE_URL;
async function setup(t) {
  const pool = await schemaPool(t);
  return { pool, store: await createPostgresMetadataStore(pool) };
}

test('reinitialization preserves bookmark checks and upgrades normalized rectangles', { skip: !connectionString }, async t => {
  const { pool, store } = await setup(t);
  const checks = async () => (await pool.query(
    "SELECT conname, oid FROM pg_constraint WHERE conrelid='bookmarks'::regclass AND contype='c' ORDER BY conname")).rows;
  assert.ok((await checks()).length >= 4);
  await pool.query(`
    DELETE FROM schema_migrations WHERE id='bookmark-absolute-v2';
    ALTER TABLE bookmarks DROP CONSTRAINT bookmarks_fill_opacity_check;
    ALTER TABLE bookmarks ADD CONSTRAINT bookmarks_x_check CHECK(x>=0 AND x<=1);
    ALTER TABLE bookmarks ADD CONSTRAINT keep_custom CHECK(length(border_color)>0);
  `);
  await store.ensureSchema();
  const first = await checks();
  assert.ok(first.some(row => row.conname === 'keep_custom'));
  await store.ensureSchema();
  assert.deepEqual(await checks(), first);
  const insert = (page, opacity, mime) => pool.query(`INSERT INTO bookmarks
    (folder,filename,page_index,x,y,width,height,border_color,fill_opacity,image_mime_type,image_path)
    VALUES ('a','b.pdf',$1,30,50,90,45,'blue',$2,$3,'test')`, [page, opacity, mime]);
  await insert(0, 0.5, 'image/jpeg');
  await assert.rejects(insert(-1, 0.5, 'image/jpeg'), { code: '23514' });
  await assert.rejects(insert(0, 2, 'image/jpeg'), { code: '23514' });
  await assert.rejects(insert(0, 0.5, 'unknown'), { code: '23514' });
});

test('cancelled deletion retains metadata, confirmed deletion collects clips and annotations once', { skip: !connectionString }, async t => {
  const { pool, store } = await setup(t);
  const book = { folder: 'A B', filename: 'one.pdf' };
  const key = [book.folder, book.filename];
  const doc = '/api/folders/A%20B/files/one.pdf';
  const stamp = { size: 42, modified_at: new Date().toISOString() };
  await store.syncBooks([{ ...book, ...stamp }]);
  await store.addTag(...key, 'saved');
  await store.setProgress(...key, 7);
  await store.setFavorite(...key, true);
  const clip = randomUUID();
  const image = clip + '/capture.jpg';
  await pool.query(`INSERT INTO bookmarks (id,folder,filename,page_index,x,y,width,height,border_color,image_path)
    VALUES ($1,$2,$3,1,20,40,55,65,'blue',$4)`, [clip, ...key, image]);
  await pool.query(`INSERT INTO annotations (id,document_id,page_index,type,geometry,style)
    VALUES ($1,$2,0,'ink','{}','{}')`, [randomUUID(), doc]);
  const ops = store.libraryFileOperations;
  const { operation } = await ops.enqueue(book, null);
  assert.deepEqual(await store.listBooksByFolder(book.folder), []);
  assert.deepEqual(await store.listBookTags(...key), []);
  assert.deepEqual(await store.listBookmarkIds(), []);
  assert.deepEqual(await store.listAllBookmarks(), []);
  await store.syncBooks([{ ...book, ...stamp }]);
  assert.deepEqual(await store.listBooksByFolder(book.folder), []);
  await ops.finish(operation, { status: 'source-changed', size: 42, modifiedAt: new Date().toISOString() });
  assert.deepEqual(await store.listBookTags(...key), ['saved']);
  assert.equal(await store.getProgress(...key), 7);
  assert.equal((await store.listFavoriteKeys()).length, 1);
  assert.deepEqual(await store.listBookmarkIds(), (await store.listAllBookmarks()).map(row => row.id));
  assert.equal((await store.listAllBookmarks()).length, 1);
  assert.equal((await store.listAnnotations(doc)).length, 1);
  const second = await ops.enqueue(book, null);
  await ops.finish(operation, { status: 'applied' });
  assert.equal((await ops.list()).length, 1);
  await ops.finish(second.operation, { status: 'applied' });
  await ops.finish(second.operation, { status: 'applied' });
  assert.deepEqual(await store.listAnnotations(doc), []);
  assert.deepEqual(await store.listAllBookmarks(), []);
  assert.deepEqual((await pool.query('SELECT image_path FROM pdf_page_edit_clip_gc')).rows, [{ image_path: image }]);
  assert.equal((await pool.query('SELECT id FROM deleted_bookmark_operations WHERE id=$1', [clip])).rowCount, 1);
});

test('tag batches reject a stale classification and roll back partial tag additions', { skip: !connectionString }, async t => {
  const { store, pool } = await setup(t);
  const key = ['Library', 'a.pdf'];
  await store.addTag(...key, 'manual');
  await assert.rejects(store.changeBookTags(...key, { expected: [], addedTags: ['manual'], removedTags: [] }), { status: 409, statusCode: 409 });
  await pool.query("ALTER TABLE tags ADD CONSTRAINT simulate_failure CHECK(name <> 'z-fail')");
  await assert.rejects(store.changeBookTags(...key, {
    expected: ['manual'], addedTags: ['a-added', 'z-fail'], removedTags: ['manual'],
  }), { code: '23514' });
  assert.deepEqual(await store.listBookTags(...key), ['manual']);
  assert.equal((await pool.query("SELECT id FROM tags WHERE name='a-added'")).rowCount, 0);
});

test('pending Drive attachment releases the pool and rejects a replaced grant', { skip: !connectionString }, async t => {
  const { pool } = await setup(t);
  const drive = createFreeDriveStore(pool);
  await drive.ensureSchema();
  const id = randomUUID();
  await pool.query("INSERT INTO free_drive_accounts VALUES ('owner',$1,'subject','mail',$2,'secret')", [id, randomUUID()]);
  await assert.rejects(drive.attach('owner', id, { id: 'folder', resourceKey: null }, async () => {
    assert.equal(pool.totalCount, pool.idleCount);
    await pool.query('UPDATE free_drive_accounts SET grant_id=$1', [randomUUID()]);
    return [];
  }), { status: 409 });
  const mountId = randomUUID();
  await pool.query("INSERT INTO free_drive_mounts(owner,id,account_id,folder_id,name) VALUES ('owner',$1,$2,'folder','test')", [mountId, id]);
  await assert.rejects(drive.attach('owner', id, { id: 'folder', resourceKey: null }, async () => {
    await drive.removeMount('owner', mountId);
    return [];
  }), { status: 409 });
  assert.equal((await pool.query('SELECT id FROM free_drive_mounts')).rowCount, 0);
});

test('folder cleanup includes descendants and keeps similarly named neighbors', { skip: !connectionString }, async t => {
  const { store, pool } = await setup(t);
  const folders = ['a_b', 'a_b/child', 'a_b2', 'axb'];
  for (const folder of folders) {
    await store.addTag(folder, 'one.pdf', 'tag');
    await pool.query(`INSERT INTO annotations (id,document_id,page_index,type,geometry,style)
      VALUES ($1,$2,0,'ink','{}','{}')`, [randomUUID(), '/api/folders/' + encodeURIComponent(folder) + '/files/one.pdf']);
  }
  await store.purgeFolder('a_b');
  assert.deepEqual((await pool.query('SELECT folder FROM book_tags ORDER BY folder COLLATE "C"')).rows.map(r => r.folder), folders.slice(2));
  assert.deepEqual((await pool.query('SELECT document_id FROM annotations ORDER BY document_id COLLATE "C"')).rows.map(r => r.document_id),
    folders.slice(2).map(folder => '/api/folders/' + folder + '/files/one.pdf'));
});
