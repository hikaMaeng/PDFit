import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { localPdfRevision, openLocalPdfVersion } from '../dist/server/pdf-page-edit/localFile.js';
import { createFoldersRouter } from '../dist/server/routes/folders.js';
import { createFilesystemService } from '../dist/server/services/filesystem.js';
import { createLibraryFileOperations } from '../dist/server/services/libraryFileOperations.js';
import { createPdfFileCache } from '../dist/server/services/pdfFileCache.js';
import { createWatcher } from '../dist/server/services/watcher.js';

async function fixture(t, { cached = {}, queued = false, unc = false, catalog } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-file-cache-'));
  const library = path.join(root, 'books');
  const disk = path.join(root, 'cache');
  await fs.mkdir(library);
  const filesystem = createFilesystemService(library, 'Library', undefined, unc);
  // Change the route's root classification only. Its path helpers still resolve
  // real files in this test's temporary directory.
  if (unc) filesystem.booksRoot = String.raw`\\server\books`;
  const cache = createPdfFileCache(disk, filesystem.volume, cached);
  const watcher = createWatcher({
    booksRoot: library, rootFolderName: 'Library', resolveFolderPath: filesystem.getFolderPath,
    watchDirectories: false, metadataStore: { syncBooks() {} }, pdfCache: cache,
  });
  let pending;
  const operations = queued ? createLibraryFileOperations({
    async findForRead(ref) {
      const visibleAt = pending?.destination ?? pending?.source;
      if (visibleAt?.folder === ref.folder && visibleAt.filename === ref.filename) return pending;
    },
    async enqueue(source, destination) {
      const stat = await fs.stat(filesystem.getFilePath(source.folder, source.filename));
      pending = { id: 'held', source, destination, size: stat.size, modifiedAt: stat.mtime.toISOString() };
      return { operation: pending, file: destination && { name: destination.filename } };
    },
  }, filesystem, watcher, { register() {}, submit() {} }, undefined, cache) : undefined;
  const router = createFoldersRouter(filesystem, watcher.refresh, undefined, undefined, undefined, undefined,
    { relocateBook: (_folder, _filename, _destination, saved) => saved, mutateFiles: watcher.mutateFiles },
    undefined, undefined, undefined, undefined, operations, undefined, undefined, cache,
    undefined, undefined, undefined, undefined, catalog);
  const server = express().use(express.json()).use('/api/folders', router).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await cache.invalidateFolder(library);
    await fs.rm(root, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/api/folders`;
  const file = (name, folder = 'Library') => `${endpoint}/${folder}/files/${name}`;
  const request = async (name, options) => {
    const response = await fetch(file(name), options);
    return { response, body: Buffer.from(await response.arrayBuffer()) };
  };
  async function waitForTier(name, tier) {
    for (let attempt = 0; attempt < 125; attempt++) {
      const result = await request(name);
      if (result.response.headers.get('X-Pdfit-Cache') === tier) return result;
      await delay(8);
    }
    assert.fail(`${name} did not reach ${tier}`);
  }
  return { request, waitForTier, file, library, disk, cache, endpoint, filesystem, watcher };
}

test('only explicit UNC preparation reaches disk on HEAD and never fills the file cache', async t => {
  let revision;
  const catalog = { async book() { return { sizeBytes: 4, revision, fileRevision: revision, tag: 'current' }; } };
  const f = await fixture(t, { unc: true, queued: true, catalog });
  const source = path.join(f.library, 'one.pdf');
  await fs.writeFile(source, 'book');
  const current = await openLocalPdfVersion(f.filesystem.volume, source);
  revision = localPdfRevision(current.stat);
  await current.handle.close();
  const run = t.mock.method(f.filesystem.volume, 'run');
  const lookup = t.mock.method(f.cache, 'lookup');
  const schedule = t.mock.method(f.cache, 'schedule');
  const plain = await f.request('one.pdf', { method: 'HEAD' });
  assert.equal(plain.response.status, 200);
  assert.equal(run.mock.callCount(), 0);
  const hint = { method: 'HEAD', headers: { 'X-Pdfit-Open': '1' } };
  // Hold the path check inside openLocalPdfVersion for the observed cold-open
  // interval. The old 8 s timeout would leave the guard offline for another 15 s.
  const check = f.filesystem.checkLocalPath;
  let delayed = false;
  t.mock.method(f.filesystem, 'checkLocalPath', async (...args) => {
    if (!delayed) {
      delayed = true;
      await new Promise(setImmediate);
      t.mock.timers.tick(11_370);
    }
    await check(...args);
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prepared = await f.request('one.pdf', hint);
  t.mock.timers.reset();
  assert.equal(delayed, true);
  assert.equal(f.filesystem.volume.isOffline(), false);
  assert.equal(prepared.response.status, 200);
  assert.equal(prepared.body.length, 0);
  assert.deepEqual(run.mock.calls.map(call => call.arguments[1]), [16_000, 16_000]);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(schedule.mock.callCount(), 0);
  await fs.writeFile(source, 'replacement');
  assert.equal((await f.request('one.pdf?pageEditRevision=' + revision)).response.status, 409);
  assert.deepEqual(run.mock.calls.slice(2).map(call => call.arguments[1]), [16_000, 16_000]);
  assert.equal((await f.request('one.pdf', hint)).response.status, 404);
});

test('PDF HTTP responses and file versions agree across cache tiers', async (t) => {
  const f = await fixture(t);
  const source = path.join(f.library, 'book.pdf');
  const original = Buffer.from('%PDF-123456789');
  await fs.writeFile(source, original);
  const fixedTime = new Date('2025-06-01T00:00:00Z');
  await fs.utimes(source, fixedTime, fixedTime);
  const first = await f.request('book.pdf', { headers: { Range: 'bytes=2-5' } });
  assert.equal(first.response.status, 206);
  assert.equal(first.response.headers.get('X-Pdfit-Cache'), 'miss');
  assert.equal(first.response.headers.get('Content-Range'), `bytes 2-5/${original.length}`);
  assert.deepEqual(first.body, original.subarray(2, 6));

  const warm = await f.waitForTier('book.pdf', 'memory');
  assert.deepEqual(warm.body, original);
  const etag = first.response.headers.get('etag');
  assert.equal(warm.response.headers.get('etag'), etag);
  const head = await f.request('book.pdf', { method: 'HEAD' });
  assert.equal(head.response.headers.get('Content-Length'), String(original.length));
  assert.equal(head.body.length, 0);
  assert.equal((await f.request('book.pdf', { cache: 'force-cache', headers: { 'If-None-Match': etag } })).response.status, 304);
  assert.equal((await f.request('book.pdf', { headers: { 'If-Range': '"old"', Range: 'bytes=2-5' } })).response.status, 200);
  assert.equal((await f.request('book.pdf', { headers: { Range: 'bytes=1000-' } })).response.status, 416);
  const download = await f.request('book.pdf?download=1');
  assert.match(download.response.headers.get('Content-Disposition'), /attachment; filename="book.pdf"/);
  assert.equal(download.response.headers.get('Content-Type'), 'application/octet-stream');

  const replacement = Buffer.from('%PDF-abcdefghi');
  assert.equal(replacement.length, original.length);
  await fs.writeFile(source, replacement);
  await fs.utimes(source, fixedTime, fixedTime);
  const changed = await f.request('book.pdf', { headers: { 'If-None-Match': etag } });
  assert.equal(changed.response.status, 200);
  assert.equal(changed.response.headers.get('X-Pdfit-Cache'), 'miss');
  assert.deepEqual(changed.body, replacement);
  const current = await openLocalPdfVersion(f.filesystem.volume, source);
  await current.handle.close();
  await f.waitForTier('book.pdf', 'memory');
  const revisioned = await f.request(`book.pdf?pageEditRevision=${localPdfRevision(current.stat)}`,
    { headers: { Range: 'bytes=-4' } });
  assert.equal(revisioned.response.status, 206);
  const changedTag = changed.response.headers.get('etag');
  assert.notEqual(changedTag, etag);
  assert.equal(revisioned.response.headers.get('etag'), changedTag);
  const conditions = { 'If-None-Match': '"other", ' + changedTag, 'Cache-Control': 'no-cache' };
  for (const method of ['GET', 'HEAD']) {
    const hit = await f.request('book.pdf?pageEditRevision=' + localPdfRevision(current.stat), { method, headers: conditions });
    assert.equal(hit.response.status, 304);
    assert.equal(hit.response.headers.get('etag'), changedTag);
    assert.equal(hit.body.length, 0);
  }
  assert.equal((await f.request('book.pdf?pageEditRevision=obsolete', { headers: conditions })).response.status, 409);
  assert.equal(revisioned.response.headers.get('X-Pdfit-Cache'), 'memory');
  assert.deepEqual(revisioned.body, replacement.subarray(-4));
  assert.equal((await f.request('book.pdf?pageEditRevision=obsolete')).response.status, 409);
});

test('LRU keeps two memory copies and twenty disk copies', async (t) => {
  const f = await fixture(t);
  for (let i = 1; i <= 21; i++) {
    await fs.writeFile(path.join(f.library, `book-${i}.pdf`), `%PDF-${i}`);
    await f.waitForTier(`book-${i}.pdf`, 'memory');
  }
  assert.equal((await fs.readdir(f.disk)).length, 20);
  assert.equal((await f.request('book-21.pdf')).response.headers.get('X-Pdfit-Cache'), 'memory');
  assert.equal((await f.request('book-20.pdf')).response.headers.get('X-Pdfit-Cache'), 'memory');
  assert.equal((await f.request('book-19.pdf')).response.headers.get('X-Pdfit-Cache'), 'disk');
  assert.equal((await f.request('book-1.pdf')).response.headers.get('X-Pdfit-Cache'), 'miss');
});

test('rename preserves a warm PDF and reconciliation purges changes', async (t) => {
  const f = await fixture(t);
  const source = path.join(f.library, 'old.pdf');
  const pdf = Buffer.from('%PDF-abcdef');
  await fs.writeFile(source, pdf);
  await f.waitForTier('old.pdf', 'memory');
  const rename = await fetch(`${f.endpoint}/files/rename`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder: 'Library', filename: 'old.pdf', newName: 'new.pdf' }),
  });
  assert.equal(rename.status, 200, await rename.text());
  const moved = await f.request('new.pdf');
  assert.equal(moved.response.headers.get('X-Pdfit-Cache'), 'memory');
  assert.deepEqual(moved.body, pdf);
  await fs.writeFile(path.join(f.library, 'new.pdf'), '%PDF-new');
  await f.watcher.refresh();
  assert.deepEqual(await fs.readdir(f.disk), []);
  const updated = await f.waitForTier('new.pdf', 'memory');
  assert.equal(updated.body.toString(), '%PDF-new');
  await fs.unlink(path.join(f.library, 'new.pdf'));
  await f.watcher.refresh();
  assert.deepEqual(await fs.readdir(f.disk), []);
  assert.equal((await f.request('new.pdf')).response.status, 404);
});

test('a queued physical rename keeps the cache before and after the worker moves the file', async (t) => {
  const f = await fixture(t, { queued: true });
  const original = path.join(f.library, 'old.pdf');
  await fs.writeFile(original, '%PDF-queued-rename');
  await f.waitForTier('old.pdf', 'memory');
  const rename = await fetch(`${f.endpoint}/files/rename`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder: 'Library', filename: 'old.pdf', newName: 'new.pdf' }),
  });
  assert.equal(rename.status, 200, await rename.text());
  assert.equal((await f.request('new.pdf')).response.headers.get('X-Pdfit-Cache'), 'memory');
  await fs.rename(original, path.join(f.library, 'new.pdf'));
  const after = await f.request('new.pdf');
  assert.equal(after.response.headers.get('X-Pdfit-Cache'), 'memory');
  assert.equal(after.body.toString(), '%PDF-queued-rename');
});

test('a scan can rebind an external rename with the same file identity', async (t) => {
  const f = await fixture(t);
  const original = path.join(f.library, 'old.pdf');
  await fs.writeFile(original, '%PDF-external-rename');
  await f.waitForTier('old.pdf', 'memory');
  await fs.rename(original, path.join(f.library, 'new.pdf'));
  await f.watcher.refresh();
  const moved = await f.request('new.pdf');
  assert.equal(moved.response.headers.get('X-Pdfit-Cache'), 'memory');
  assert.equal(moved.body.toString(), '%PDF-external-rename');
  assert.equal((await f.request('old.pdf')).response.status, 404);
});

test('request invalidation is scoped to the changed PDF', async (t) => {
  const f = await fixture(t);
  const a = path.join(f.library, 'A.pdf');
  const b = path.join(f.library, 'B.pdf');
  const aRead = f.cache.trackRead(a);
  const bRead = f.cache.trackRead(b);
  await f.cache.invalidate(a);
  assert.equal(aRead.isCurrent(), false);
  assert.equal(bRead.isCurrent(), true);
  aRead.close();
  bRead.close();
});

test('invalidation during a cache fill discards the partial file', async (t) => {
  const f = await fixture(t);
  const source = path.join(f.library, 'partial.pdf');
  await fs.writeFile(source, Buffer.alloc(2 * 1024 * 1024, 17));
  const stat = await fs.stat(source, { bigint: true });
  const resume = Promise.withResolvers();
  const filling = Promise.withResolvers();
  let calls = 0;
  const cache = createPdfFileCache(f.disk, {
    async run(operation) {
      if (++calls === 2) {
        filling.resolve();
        await resume.promise;
      }
      return operation();
    },
    isOffline: () => false,
  });
  cache.schedule(source, source, stat);
  await filling.promise;
  try {
    assert.deepEqual((await fs.readdir(f.disk)).map(path.extname), ['.part']);
    await cache.invalidate(source);
  } finally { resume.resolve(); }
  for (let attempt = 0; attempt < 100 && (await fs.readdir(f.disk)).length; attempt++) await delay(10);
  assert.deepEqual(await fs.readdir(f.disk), []);
});

test('accepted deletion blocks reads while the worker still holds the original', async (t) => {
  const f = await fixture(t, { queued: true });
  const source = path.join(f.library, 'book.pdf');
  await fs.writeFile(source, '%PDF-queued');
  await f.waitForTier('book.pdf', 'memory');
  assert.equal((await f.request('book.pdf', { method: 'DELETE' })).response.status, 200);
  assert.equal(await fs.readFile(source, 'utf8'), '%PDF-queued');
  assert.deepEqual(await fs.readdir(f.disk), []);
  assert.equal((await f.request('book.pdf')).response.status, 404);
  assert.equal((await f.request('book.pdf', { headers: { Range: 'bytes=0-3' } })).response.status, 404);
});
