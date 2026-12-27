import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import pg from 'pg';
import express from 'express';
import { catalogCover } from '../dist/server/covers/coverOverrideStore.js';
import { once } from 'node:events';
import { createFoldersRouter } from '../dist/server/routes/folders.js';
import { createFilesystemService } from '../dist/server/services/filesystem.js';
import { createPostgresMetadataStore } from '../dist/server/postgres/index.js';
import { createOcrService } from '../dist/server/ocr/ocrService.js';
import { speechAudioProfile, speechLineIds } from '../dist/server/page-speech/audioCache.js';
import { createPageEditCoordinator } from '../dist/server/pdf-page-edit/coordinator.js';
import { updatePdfPageEdit } from '../dist/server/postgres/pdfPageEdit.js';

const connectionString = process.env.PDFIT_TEST_DATABASE_URL;
test('an offline library supports metadata, OCR edits, remapping and deletion', { skip: !connectionString }, async t => {
  const schema = 'reader_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  const root = await mkdtemp(path.join(tmpdir(), 'reader-catalog-'));
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    await rm(root, { recursive: true, force: true });
  });
  const store = await createPostgresMetadataStore(pool, path.join(root, 'assets'));
  const catalog = store.readerCatalog;
  const offline = () => assert.fail('attempted to access the offline library');
  const endpoint = { baseUrl: 'https://example.invalid', model: 'test', voice: 'first' };
  let voice = endpoint;
  const ocr = createOcrService({
    resolveSpeech: async () => voice,
    catalog, catalogPath: () => 'unmounted.pdf', cacheRoot: null,
    resolveStampedSource: offline, resolveSourcePath: offline, submit: offline,
    pageSearchIndex: {
      readPage: store.readPageOcrText.bind(store), listPages: store.listPageOcrIndexes.bind(store),
      save: offline, removePage: offline,
    },
  });
  const edits = createPageEditCoordinator({ volume: { run: offline }, getFilePath: offline },
    store.pageEditJournal, () => ocr, offline, undefined, catalog);
  const folder = 'Books', filename = 'example.pdf';
  const book = { folder, filename };
  const modified_at = new Date(1700000000000).toISOString();
  await store.syncBooks([{ ...book, size: 800, modified_at }]);
  const { stamp, revision } = await catalog.book(book);
  assert.deepEqual(await edits.describe(book), { revision, sizeBytes: 800 });
  const filesystem = createFilesystemService(path.join(root, 'missing'), 'Books');
  const app = express();
  app.use(createFoldersRouter({
    ...filesystem, listFolders: offline, listChildFolderNames: offline, volume: { run: offline },
  }, offline, undefined, () => store.listFolderBookCounts(), () => store.listFolderColors(),
  undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  edits, { trackRead: offline }, undefined, undefined, undefined, undefined, catalog));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const url = base + '/Books/files/example.pdf?pageEditRevision=' + revision;
  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Length'), '800');
  const tag = head.headers.get('ETag');
  assert.ok(tag);
  assert.equal((await fetch(url, { headers: { 'If-None-Match': tag } })).status, 304);
  assert.equal((await fetch(url + 'stale', { headers: { 'If-None-Match': tag } })).status, 409);
  assert.equal((await fetch(base + '/refresh', { method: 'POST' }).then(r => r.json()))[0].pdfCount, 1);
  await store.savePageOcrText(folder, filename, stamp, 40, 'Cinema Studio');
  const original = await edits.write(book, revision, () => ocr.getCachedPage(folder, filename, 40));
  assert.equal(original.text, 'Cinema Studio');
  assert.equal(await ocr.getCachedPage(folder, filename, 42), null);
  assert.equal((await ocr.loadPageTextLayer(folder, filename, 40)).text, original.text);
  const changed = await ocr.savePageText(folder, filename, 40, original.revision, 'new text');
  assert.equal(await store.readPageOcrText(folder, filename, stamp, 40), 'new text');
  const blank = { text: '', source: 'blank', pageIndex: 41, pageCount: 324 };
  await catalog.write(book, stamp, 41, blank);
  assert.deepEqual(await ocr.listScanPages(folder, filename, 'display'), { pages: [40], blankPages: [41] });
  const progress = async () => (await ocr.listScanPages(folder, filename, 'display')).speechPages;
  const speech = await ocr.savePageSpeechScript(folder, filename, 40, changed.revision, null, ['One.', 'Two.']);
  const profile = speechAudioProfile(endpoint);
  assert.deepEqual(await progress(), [{ pageIndex: 40, ready: 0, total: 2 }]);
  assert.equal((await ocr.listScanPages(folder, filename)).speechPages, undefined);
  await catalog.audio(speech.lineIds[1], profile, true);
  assert.deepEqual(await progress(), [{ pageIndex: 40, ready: 1, total: 2 }]);
  await catalog.audio(speech.lineIds[0], profile, true);
  assert.deepEqual(await progress(), [{ pageIndex: 40, ready: 2, total: 2 }]);
  voice = { ...endpoint, voice: 'other' };
  assert.deepEqual(await progress(), [{ pageIndex: 40, ready: 0, total: 2 }]);
  voice = null;
  assert.deepEqual(await progress(), [{ pageIndex: 40, ready: 0, total: 2 }]);
  voice = endpoint;
  await ocr.savePageSpeechScript(folder, filename, 40, changed.revision, speech.scriptRevision, null);
  assert.equal(await progress(), undefined);
  const legacy = { sentences: ['Old.'], scriptRevision: randomUUID() };
  await catalog.write(book, stamp, 40, { ...changed, speech: legacy });
  await catalog.audio(speechLineIds(legacy)[0], profile, true);
  assert.deepEqual(await progress(), [{ pageIndex: 40, ready: 1, total: 1 }]);
  assert.deepEqual(await catalog.speechPages({ ...book, stamp: 'other' }, profile), []);
  await ocr.deletePageText(folder, filename, 40, changed.revision);
  assert.equal(await progress(), undefined);
  await catalog.write(book, stamp, 40, original, true);
  assert.equal(await ocr.getCachedPage(folder, filename, 40), null);
  await catalog.write(book, stamp, 42, { ...blank, pageIndex: 42, text: 'keep', source: 'vision' });
  const client = await pool.connect();
  try {
    // Adjacent OCR records collide if insertion reuses a key before its row has moved.
    await catalog.write(book, stamp, 0, { ...blank, pageIndex: 0 });
    await client.query('BEGIN');
    await updatePdfPageEdit(client, { ...book, size: 850, modified_at: new Date(1700000005000).toISOString() },
      { size: 800, modifiedAt: modified_at }, { page: 1, operation: 'insert-before', pageCount: 325 });
    const shifted = await client.query(`
      SELECT page_index, payload->'pageIndex' AS target, payload->'pageCount' AS pages, payload->>'text' AS body
      FROM reader_ocr_pages WHERE payload IS NOT NULL ORDER BY page_index
    `);
    assert.deepEqual(shifted.rows, [
      { page_index: 1, target: 1, pages: 325, body: '' },
      { page_index: 42, target: 42, pages: 325, body: '' },
      { page_index: 43, target: 43, pages: 325, body: 'keep' },
    ]);
    await client.query('ROLLBACK');
    await client.query('BEGIN');
    await updatePdfPageEdit(client, { ...book, size: 900, modified_at: new Date(1700000010000).toISOString() },
      { size: 800, modifiedAt: modified_at }, { page: 1, operation: 'delete', pageCount: 323 });
    await client.query('COMMIT');
  } finally { client.release(); }
  await assert.rejects(edits.write(book, revision, offline), { code: 'conflict' });
  await assert.rejects(catalog.write(book, stamp, 41, blank), { status: 409 });
  assert.deepEqual(await ocr.listScanPages(folder, filename), { pages: [41], blankPages: [40] });
  assert.equal((await ocr.getCachedPage(folder, filename, 41)).text, 'keep');
  const { rows: [moved] } = await pool.query('SELECT body, embedding_body, body_is_full FROM book_page_ocr_search WHERE page_index=41');
  assert.deepEqual(moved, { body: 'keep', embedding_body: null, body_is_full: true });
  assert.equal(await ocr.pdfPageCount(folder, filename), 323);
  await catalog.setCover(book, { ...book, version: '1', type: 'image/jpeg' });
  assert.match(catalogCover(root, await catalog.cover(folder, filename)).path, /[a-f0-9]{40}\.1\.jpg$/);
  assert.equal(catalogCover(root, { ...book, version: '../bad', type: 'image/jpeg' }), null);
  assert.equal(await catalog.bookstoreContents(book, undefined, async () => null), null);
  assert.equal(await catalog.bookstoreContents(book, undefined, offline), null);
  const contents = { title: 'Example', contents: '1. Introduction' };
  assert.deepEqual(await catalog.bookstoreContents(book, '9780000000000', async () => contents), contents);
  assert.deepEqual(await catalog.bookstoreContents(book, '9780000000000', offline), contents);
  await catalog.rememberFolders(['Shelf']);
  await catalog.audio('sample', 'profile', true);
  assert.deepEqual(await catalog.ready(['other', 'sample'], 'profile'), ['sample']);
  await catalog.removeAudio(['sample']);
  assert.deepEqual(await catalog.ready(['sample'], 'profile'), []);
  const removed = [];
  await catalog.cleanAudio(async id => removed.push(id));
  await catalog.cleanAudio(offline);
  assert.deepEqual(removed, ['sample']);
  await store.relocateBook(folder, filename, 'Shelf', { name: filename, size: 900, modifiedAt: new Date(1700000010000).toISOString() });
  assert.equal((await catalog.listCovers())[0].folder, 'Shelf');
  assert.equal((await ocr.getCachedPage('Shelf', filename, 41)).text, 'keep');
  await store.purgeFile('Shelf', filename);
  assert.deepEqual(await catalog.listCovers(), []);
  assert.deepEqual(await catalog.listBooks(), []);
  assert.equal((await pool.query('SELECT * FROM reader_ocr_pages')).rowCount, 0);
});
