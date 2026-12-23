import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import pg from 'pg';
import { createCoverOverrideStore } from '../dist/server/covers/coverOverrideStore.js';
import { createPostgresMetadataStore } from '../dist/server/postgres/index.js';
import { createCoversRouter } from '../dist/server/routes/covers.js';
import { createFoldersRouter } from '../dist/server/routes/folders.js';
import { createFilesystemService } from '../dist/server/services/filesystem.js';
import { createLibraryFileOperations } from '../dist/server/services/libraryFileOperations.js';
import operationScript from '../dist/server/services/libraryFileOperation.worker.js';
import { createWatcher } from '../dist/server/services/watcher.js';
import { TaskScheduler } from '../dist/server/tasks/taskScheduler.js';

const database = process.env.PDFIT_TEST_DATABASE_URL;

test('exclusive file publication works without replacing an occupied destination', async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-exclusive-move-'));
  context.after(async () => {
    assert.ok(path.basename(root).startsWith('pdfit-exclusive-move-'));
    await fs.rm(root, { recursive: true, force: true });
  });
  const source = path.join(root, '원본.pdf');
  const destination = path.join(root, '대상.pdf');
  const staging = path.join(root, '.pdfit-staged');
  await fs.writeFile(source, 'first PDF');
  const stat = await fs.stat(source);
  const operation = { source, destination, staging, size: stat.size, modifiedAt: stat.mtime.toISOString(), libraryRoot: root };
  assert.deepEqual(await operationScript.run(operation), { status: 'applied' });
  assert.equal(await fs.readFile(destination, 'utf8'), 'first PDF');
  await assert.rejects(fs.stat(source), { code: 'ENOENT' });
  await fs.writeFile(source, 'another PDF');
  const next = await fs.stat(source);
  assert.deepEqual(await operationScript.run({ ...operation, size: next.size, modifiedAt: next.mtime.toISOString() }), { status: 'restore' });
  assert.equal(await fs.readFile(destination, 'utf8'), 'first PDF');
  assert.equal(await fs.readFile(source, 'utf8'), 'another PDF');
});

test('Free commits PDF mutations before disk I/O and reconciles them across scans and retries', { skip: !database, timeout: 20000 }, async (context) => {
  const schema = `file_operations_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: database });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-file-operations-'));
  let runtime;
  let server;
  let pendingAttempt;
  context.after(async () => {
    pendingAttempt?.resolve();
    await runtime?.scheduler.whenIdle();
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    await fs.rm(root, { recursive: true, force: true });
  });
  const library = path.join(root, 'Library');
  const destination = path.join(library, 'Shelf');
  await fs.mkdir(destination, { recursive: true });
  const store = await createPostgresMetadataStore(pool, path.join(root, 'bookmarks'));
  const covers = createCoverOverrideStore(path.join(root, 'covers'));
  const image = Buffer.from('custom cover fixture');
  const setCover = (folder, filename) => covers.set(folder, filename, { bytes: image, type: 'image/png' }, { source: 'upload', title: 'Fixture' });
  const filesystem = createFilesystemService(library, 'Library');
  const watcher = createWatcher({ booksRoot: library, rootFolderName: 'Library', resolveFolderPath: filesystem.getFolderPath, metadataStore: store, watchDirectories: false });

  const holdAttempt = (runner) => {
    const gate = Promise.withResolvers();
    pendingAttempt = gate;
    runner.block = gate.promise;
    return gate.resolve;
  };
  function start() {
    const runner = {
      size: 1, busy: false, block: null, simulatedFailure: false,
      get idleSlots() { return this.busy ? 0 : 1; },
      async run({ payload }) {
        this.busy = true;
        try {
          await this.block;
          this.block = null;
          if (this.simulatedFailure) throw new Error('Simulated SMB outage');
          return { ok: true, result: await operationScript.run(payload), durationMs: 0 };
        } finally { this.busy = false; }
      },
    };
    const scheduler = new TaskScheduler({ intervalMs: 3600000, runner });
    const operations = createLibraryFileOperations(store.libraryFileOperations, filesystem, watcher, scheduler, covers);
    return { operations, scheduler, runner };
  }

  runtime = start();
  const app = express().use(express.json());
  function router(operations) {
    return createFoldersRouter(filesystem, watcher.refresh, (folder) => store.listBooksByFolder(folder),
      undefined, undefined, undefined, {
        commitUpload: watcher.commitUpload, mutateFiles: watcher.mutateFiles,
        purgeFile: store.purgeFile.bind(store), purgeFolder: store.purgeFolder.bind(store),
        relocateFolder: store.relocateFolder?.bind(store),
      }, undefined, undefined, { find: async () => null, resolve: async () => ({ state: 'missing' }) }, covers, operations);
  }
  let foldersRouter = router(runtime.operations);
  const coverRouter = () => createCoversRouter({ filesystem, store: covers, fileOperations: runtime.operations });
  let coversRouter = coverRouter();
  app.use('/api/folders', (req, res, next) => foldersRouter(req, res, next));
  app.use('/api/covers', (req, res, next) => coversRouter(req, res, next));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const origin = `http://127.0.0.1:${server.address().port}/api/folders`;
  const coversUrl = new URL('../covers', `${origin}/`);
  const request = (url, method = 'GET', body) => fetch(`${origin}${url}`, {
    method, signal: AbortSignal.timeout(4000),
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const rename = (filename, newName) => request('/files/rename', 'PATCH', { folder: 'Library', filename, newName });
  const names = async (folder = 'Library') => (await (await request(`/${folder}/files`)).json()).map(({ name }) => name);
  const coverPaths = async () => (await (await fetch(coversUrl)).json()).overrides.map(({ folder, filename }) => `${folder}/${filename}`).sort();
  const thumbnail = (folder, filename) => request(`/${folder}/files/${filename}/thumbnail`);
  const checkCover = async (folder, filename) => {
    const response = await thumbnail(folder, filename);
    assert.equal(response.status, 200, `cover for ${folder}/${filename}`);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), image);
  };
  const create = async (filename, content = 'fixture contents') => {
    const file = path.join(library, filename);
    await fs.writeFile(file, content);
    const stat = await fs.stat(file);
    await store.syncBooks([{ folder: 'Library', filename, size: stat.size, modified_at: stat.mtime.toISOString() }]);
    return file;
  };

  const original = await create('original.pdf');
  await setCover('Library', 'original.pdf');
  await store.initializeBookOutline('Library', 'original.pdf', [{ key: 'chapter', page: 1, title: 'Fixture chapter', depth: 0 }]);
  await pool.query(`
    INSERT INTO book_page_ocr_search (folder, filename, page_index, source_size, source_modified_at, body)
    SELECT folder, filename, 0, size, modified_at, 'Fixture OCR body' FROM books WHERE filename = 'original.pdf'
  `);
  await pool.query(`
    ALTER TABLE book_outline_search DROP CONSTRAINT book_outline_search_folder_filename_fkey,
      ADD FOREIGN KEY (folder, filename) REFERENCES book_outlines (folder, filename) ON DELETE CASCADE;
    ALTER TABLE book_page_ocr_search DROP CONSTRAINT book_page_ocr_search_folder_filename_fkey,
      ADD FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON DELETE CASCADE;
    DELETE FROM schema_migrations WHERE id = 'content-search-relocate-v1';
  `);
  await store.ensureSchema();
  await store.addTag('Library', 'original.pdf', 'fixture-tag');
  await store.bookComments.createBookComment({ folder: 'Library', filename: 'original.pdf' }, { id: randomUUID(), body: 'fixture comment' });
  let release = holdAttempt(runtime.runner);
  assert.equal((await rename('original.pdf', 'renamed.pdf')).status, 200);
  assert.deepEqual(await names(), ['renamed.pdf']);
  assert.deepEqual(await store.listBookTags('Library', 'renamed.pdf'), ['fixture-tag']);
  assert.equal((await store.bookComments.listBookComments({ folder: 'Library', filename: 'renamed.pdf' }, 1)).total, 1);
  assert.equal(await fs.readFile(original, 'utf8'), 'fixture contents');
  await checkCover('Library', 'renamed.pdf');
  assert.deepEqual(await coverPaths(), ['Library/renamed.pdf']);
  assert.equal((await store.searchBookContent({ folder: 'Library', filename: 'renamed.pdf' }, 'outline', 'chapter')).hits.length, 1);
  assert.equal((await store.searchBookContent({ folder: 'Library', filename: 'renamed.pdf' }, 'page-ocr', 'fixture')).hits.length, 1);
  const restore = new URL(coversUrl);
  restore.search = new URLSearchParams({ folder: 'Library', filename: 'renamed.pdf' });
  assert.equal((await fetch(restore, { method: 'DELETE' })).status, 409);
  assert.equal(await (await request('/Library/files/renamed.pdf')).text(), 'fixture contents');
  assert.equal((await request('/Library/files/renamed.pdf', 'DELETE')).status, 409);
  assert.equal((await rename('original.pdf', 'renamed.pdf')).status, 200);
  const upload = new FormData();
  upload.append('files', new Blob(['replacement']), 'original.pdf');
  assert.equal((await fetch(`${origin}/Library/files`, { method: 'POST', body: upload })).status, 409);
  assert.equal((await request('/refresh', 'POST')).status, 200);
  assert.deepEqual(await names(), ['renamed.pdf'], 'a scan cannot reinsert a pending old path');
  release();
  await runtime.scheduler.whenIdle();
  await assert.rejects(fs.stat(original), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(library, 'renamed.pdf'), 'utf8'), 'fixture contents');
  assert.equal(await covers.get('Library', 'original.pdf'), null);
  await checkCover('Library', 'renamed.pdf');

  runtime.runner.simulatedFailure = true;
  assert.equal((await request('/move', 'POST', { fromFolder: 'Library', toFolder: 'Shelf', filename: 'renamed.pdf' })).status, 200);
  assert.deepEqual(await names(), []);
  assert.deepEqual(await names('Shelf'), ['renamed.pdf']);
  await runtime.scheduler.whenIdle();
  assert.equal((await runtime.operations.status()).pending, 1);
  assert.match((await runtime.operations.status()).failures[0].error, /Simulated SMB outage/);
  await checkCover('Shelf', 'renamed.pdf');
  assert.deepEqual(await coverPaths(), ['Shelf/renamed.pdf']);
  assert.equal(await (await request('/Shelf/files/renamed.pdf')).text(), 'fixture contents');
  await runtime.scheduler.stop();
  runtime = start();
  foldersRouter = router(runtime.operations);
  coversRouter = coverRouter();
  await runtime.scheduler.planNow();
  await runtime.scheduler.whenIdle();
  assert.equal((await runtime.operations.status()).pending, 0);
  assert.equal(await fs.readFile(path.join(destination, 'renamed.pdf'), 'utf8'), 'fixture contents');
  assert.deepEqual(await store.listBookTags('Shelf', 'renamed.pdf'), ['fixture-tag']);
  await checkCover('Shelf', 'renamed.pdf');

  const old = await create('conflict-source.pdf');
  release = holdAttempt(runtime.runner);
  assert.equal((await rename('conflict-source.pdf', 'external.pdf')).status, 200);
  assert.equal((await thumbnail('Library', 'external.pdf')).status, 202);
  await fs.writeFile(path.join(library, 'external.pdf'), 'external replacement');
  release();
  await runtime.scheduler.whenIdle();
  assert.equal(await fs.readFile(old, 'utf8'), 'fixture contents');
  assert.equal(await fs.readFile(path.join(library, 'external.pdf'), 'utf8'), 'external replacement');
  assert.deepEqual(await names(), ['conflict-source.pdf']);

  const waitingIO = Promise.withResolvers();
  const ioStarted = Promise.withResolvers();
  const inFlight = watcher.mutateFiles(() => { ioStarted.resolve(); return waitingIO.promise; });
  await ioStarted.promise;
  release = holdAttempt(runtime.runner);
  try {
    assert.equal((await request('/Shelf/files/renamed.pdf', 'DELETE')).status, 200);
    assert.deepEqual(await names('Shelf'), []);
    assert.deepEqual(await store.listBookTags('Shelf', 'renamed.pdf'), []);
    assert.equal(await fs.readFile(path.join(destination, 'renamed.pdf'), 'utf8'), 'fixture contents');
    assert.deepEqual(await coverPaths(), []);
  } finally { waitingIO.resolve(); }
  await inFlight;
  assert.equal((await request('/refresh', 'POST')).status, 200);
  assert.deepEqual(await names('Shelf'), []);
  release();
  await runtime.scheduler.whenIdle();
  await assert.rejects(fs.stat(path.join(destination, 'renamed.pdf')), { code: 'ENOENT' });
  assert.equal(await covers.get('Shelf', 'renamed.pdf'), null);

  await fs.writeFile(path.join(destination, 'kept.pdf'), 'folder rename fixture');
  await watcher.refresh();
  await store.addTag('Shelf', 'kept.pdf', 'folder-tag');
  await store.initializeBookOutline('Shelf', 'kept.pdf', [{ key: 'chapter', page: 1, title: 'Folder chapter', depth: 0 }]);
  await setCover('Shelf', 'kept.pdf');
  assert.equal((await request('/Shelf', 'PATCH', { newName: 'NewShelf' })).status, 200);
  assert.deepEqual(await names('Shelf'), []);
  assert.deepEqual(await names('NewShelf'), ['kept.pdf']);
  assert.deepEqual(await store.listBookTags('NewShelf', 'kept.pdf'), ['folder-tag']);
  assert.equal((await store.searchBookContent({ folder: 'NewShelf', filename: 'kept.pdf' }, 'outline', 'chapter')).hits.length, 1);
  assert.deepEqual(await coverPaths(), ['NewShelf/kept.pdf']);
  await checkCover('NewShelf', 'kept.pdf');
  assert.equal((await request('/NewShelf', 'DELETE')).status, 200);
  assert.equal(await covers.get('NewShelf', 'kept.pdf'), null);
  assert.deepEqual(await coverPaths(), []);

  const stale = await create('already-absent.pdf');
  await fs.unlink(stale);
  assert.equal((await request('/Library/files/already-absent.pdf', 'DELETE')).status, 200);
  await runtime.scheduler.whenIdle();
  assert.equal((await names()).includes('already-absent.pdf'), false);
  const replaced = await create('replaced.pdf');
  release = holdAttempt(runtime.runner);
  assert.equal((await request('/Library/files/replaced.pdf', 'DELETE')).status, 200);
  assert.equal((await names()).includes('replaced.pdf'), false);
  await fs.writeFile(replaced, 'New contents written on the share');
  release();
  await runtime.scheduler.whenIdle();
  assert.equal(await fs.readFile(replaced, 'utf8'), 'New contents written on the share');
  assert.ok((await store.listBooksByFolder('Library')).some(({ filename, size }) => filename === 'replaced.pdf' && size === 33));
  assert.equal((await runtime.operations.status()).pending, 0);
});
