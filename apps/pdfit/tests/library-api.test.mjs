import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import pg from 'pg';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { createPdfitCommonRouterAssembly, createPdfitTaskScheduler } from '@pdfit/pdfit/server';
import { createPostgresMetadataStore } from '@pdfit/pdfit/server/postgres';
import { TOKEN_PATH, LIBRARY_API } from '@pdfit/pdfit/common/protocol/library-api';
import { apiTokenSchema, tokenSettings, readBearer } from '../dist/server/library-api/tokens.js';
import { libraryRouter } from '../dist/server/library-api/router.js';

const connectionString = process.env.FREE_DRIVE_TEST_DATABASE_URL;

test('reject missing and unsigned library tokens', () => {
  for (const value of ['', 'Bearer pdfit_other.' + 'a'.repeat(43) + '.' + 'x'.repeat(43), 'Basic abc']) {
    assert.equal(readBearer('secret', value), null);
  }
});

test('library token scope, lifecycle and UI mutation side effects', { skip: !connectionString }, async t => {
  // Match the dev server. Keep OCR queue rows observable and do not contact bookstores.
  const previous = process.env.PDFIT_BACKGROUND_TASKS;
  process.env.PDFIT_BACKGROUND_TASKS = 'off';
  t.after(() => {
    if (previous === undefined) delete process.env.PDFIT_BACKGROUND_TASKS;
    else process.env.PDFIT_BACKGROUND_TASKS = previous;
  });
  const root = await mkdtemp(path.join(tmpdir(), 'pdfit-library-api-'));
  const booksRoot = path.join(root, 'books');
  const schema = 'test_api_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  const scheduler = createPdfitTaskScheduler({ periodic: false });
  let assembly, server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    assembly?.stopScans();
    await assembly?.closeChunks();
    await scheduler.stop();
    await pool.end();
    try { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
    finally { await admin.end(); await rm(root, { recursive: true }); }
  });
  await mkdir(booksRoot);
  await admin.query('CREATE SCHEMA ' + schema);
  await pool.query(apiTokenSchema);
  await pool.query(apiTokenSchema);
  const store = await createPostgresMetadataStore(pool, path.join(root, 'bookmarks'));
  assembly = createPdfitCommonRouterAssembly({
    metadataStore: store, readerCatalog: store.readerCatalog, booksRoot, booksRootName: 'Root',
    watcherEnabled: false, strictLocalPaths: true, legacyBookmarkAssets: false,
    backgroundTasks: { scheduler, autoStart: false, thumbnailRoot: path.join(root, 'thumbs') },
  });
  const changes = [];
  assembly.watcher.bus.on('change', name => changes.push(name));
  const workspace = express.Router();
  for (const mount of assembly.routers) workspace.use(mount.path, mount.router);
  const app = express();
  const secret = randomUUID();
  let leases = 0;
  app.use(LIBRARY_API, libraryRouter({
    secret, async acquire(id) {
      assert.equal(id, 'owner');
      leases++;
      return { scope: { pool }, release: () => leases-- };
    },
    async open(id) { assert.equal(id, 'owner'); return workspace; },
  }));
  app.use(express.json(), tokenSettings(pool, 'owner', secret));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const json = data => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const issue = () => fetch(base + TOKEN_PATH, { method: 'POST', ...json({ name: 'automation' }) });
  const issued = await issue();
  assert.equal(issued.status, 201);
  const { token, info } = await issued.json();
  assert.deepEqual(await (await fetch(base + TOKEN_PATH)).json(), [info]);
  assert.equal(readBearer(secret, 'Bearer ' + token.replace('owner', 'other')), null);
  assert.equal(readBearer(randomUUID(), 'Bearer ' + token), null);
  const api = base + LIBRARY_API;
  async function call(method, route, data, status = 200) {
    const payload = data instanceof FormData ? { body: data } : Buffer.isBuffer(data)
      ? { body: data, headers: { 'Content-Type': 'application/octet-stream' } } : data ? json(data) : {};
    const result = await fetch(api + route, { method, ...payload, headers: { ...payload.headers, Authorization: 'Bearer ' + token } });
    const body = await result.text();
    assert.equal(result.status, status, method + ' ' + route + ' → ' + result.status + ' ' + body);
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    if (status === 200) return JSON.parse(body);
  }
  assert.equal((await fetch(api + '/folders?token=ignored', { headers: { Cookie: 'session=abc' } })).status, 401);
  assert.equal((await fetch(api + '/folders', { headers: { Authorization: 'Bearer ' + token, 'X-Pdfit-Account': 'other' } })).status, 403);
  await call('GET', '/settings/api-tokens', null, 404);
  await call('POST', '/settings/api-tokens', { name: 'other' }, 404);
  await call('GET', '/tags/book/Books/missing.pdf', null, 404);
  await call('POST', '/folders/move', { fromFolder: '..', toFolder: 'Books', filename: 'a.pdf' }, 400);
  await call('DELETE', '/folders/Books', null, 404);
  await call('POST', '/folders', { name: 'Books' });
  await call('POST', '/folders', { name: '한글', parent: 'Books' });
  assert.ok((await call('GET', '/folders')).some(f => f.name === 'Books/한글'));
  const folder = encodeURIComponent('Books/한글');
  const files = '/folders/' + folder + '/files';
  const doc = await PDFDocument.create();
  doc.addPage();
  const pdf = new Blob([await doc.save()], { type: 'application/pdf' });
  const form = new FormData();
  form.append('files', pdf, 'book.pdf');
  form.append('files', new Blob(['invalid']), 'bad.pdf');
  await call('POST', files, form, 400);
  assert.deepEqual(await readdir(path.join(booksRoot, 'Books', '한글')), []);
  form.set('files', pdf, 'book.pdf');
  assert.equal((await call('POST', files, form))[0].name, 'book.pdf');
  assert.equal((await call('GET', files))[0].name, 'book.pdf');
  const scans = async () => (await pool.query('SELECT folder, filename FROM book_registration_scans')).rows;
  assert.deepEqual(await scans(), [{ folder: 'Books/한글', filename: 'book.pdf' }]);
  await call('GET', files + '/book.pdf', null, 404);
  const tags = '/tags/book/' + folder + '/book.pdf';
  await call('POST', tags, { tag: 'read', driveFileId: 'drive' }, 400);
  await call('POST', tags, { tag: 23 }, 400);
  await call('POST', tags, { tag: 'read' });
  assert.equal(changes.at(-1), 'tags-changed');
  assert.deepEqual(await call('GET', tags), ['read']);
  await call('DELETE', tags + '/read');
  assert.deepEqual(await call('GET', tags), []);
  await call('POST', tags, { tag: 'keep' });
  await store.setFavorite('Books/한글', 'book.pdf', true);
  const query = '?folder=' + folder + '&filename=book.pdf';
  const png = await sharp({ create: { width: 8, height: 10, channels: 3, background: 'red' } }).png().toBuffer();
  const cover = () => call('PUT', '/covers/image' + query + '&source=upload', png);
  assert.equal((await cover()).source, 'upload');
  assert.equal((await call('DELETE', '/covers' + query)).removed, true);
  await cover();
  const settle = async () => {
    for (let i = 0; i < 200; i++) {
      const state = await assembly.fileOperations.status();
      assert.deepEqual(state.failures, []);
      if (!state.pending) return;
      await delay(50);
    }
    assert.fail('File operation did not settle');
  };
  await call('PATCH', '/folders/files/rename', { folder: 'Books/한글', filename: 'book.pdf', newName: 'new.pdf' });
  await settle();
  await call('POST', '/folders/move', { fromFolder: 'Books/한글', toFolder: 'Books', filename: 'new.pdf' });
  await settle();
  assert.deepEqual(await call('GET', '/tags/book/Books/new.pdf'), ['keep']);
  assert.deepEqual(await store.listFavoriteKeys(), [{ folder: 'Books', filename: 'new.pdf' }]);
  assert.deepEqual(await scans(), [{ folder: 'Books', filename: 'new.pdf' }]);
  assert.equal((await store.readerCatalog.listCovers())[0].filename, 'new.pdf');
  await call('DELETE', '/folders/Books/files/new.pdf');
  await settle();
  assert.deepEqual(await store.listFavoriteKeys(), []);
  assert.deepEqual(await scans(), []);
  assert.deepEqual(await store.readerCatalog.listCovers(), []);
  assert.deepEqual(await store.listBookTags('Books', 'new.pdf'), []);
  assert.deepEqual(await readdir(path.join(booksRoot, 'Books')), ['한글']);
  for (const event of ['folders-changed', 'tags-changed', 'covers-changed', 'favorites-changed']) assert.ok(changes.includes(event));
  await pool.query("UPDATE library_api_tokens SET expires_at=now()-interval '1 day'");
  await call('GET', '/folders', null, 401);
  await pool.query("UPDATE library_api_tokens SET expires_at=now()+interval '1 day'");
  assert.equal((await fetch(base + TOKEN_PATH + '/' + info.id, { method: 'DELETE' })).status, 204);
  await call('GET', '/folders', null, 401);
  assert.equal(leases, 0);
});
