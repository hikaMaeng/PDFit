import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { localPdfRevision, openLocalPdfVersion } from '../dist/server/pdf-page-edit/localFile.js';
import { createFoldersRouter } from '../dist/server/routes/folders.js';
import { createFilesystemService } from '../dist/server/services/filesystem.js';
import { createLibraryFileOperations } from '../dist/server/services/libraryFileOperations.js';
import { createWatcher } from '../dist/server/services/watcher.js';

async function fixture(t, { queued = false, unc = false, catalog } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-direct-read-'));
  const library = path.join(root, 'books');
  await fs.mkdir(library);
  const filesystem = createFilesystemService(library, 'Library', undefined, unc);
  // Change the route's root classification only. Its path helpers still resolve
  // real files in this test's temporary directory.
  if (unc) filesystem.booksRoot = String.raw`\\server\books`;
  const watcher = createWatcher({
    booksRoot: library, rootFolderName: 'Library', resolveFolderPath: filesystem.getFolderPath,
    watchDirectories: false, metadataStore: { syncBooks() {} },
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
  }, filesystem, watcher, { register() {}, submit() {} }) : undefined;
  const router = createFoldersRouter(filesystem, watcher.refresh, undefined, undefined, undefined, undefined,
    { relocateBook: (_folder, _filename, _destination, saved) => saved, mutateFiles: watcher.mutateFiles },
    undefined, undefined, undefined, undefined, operations, undefined, undefined,
    undefined, undefined, undefined, catalog);
  const server = express().use(express.json()).use('/api/folders', router).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/api/folders`;
  const file = (name, folder = 'Library') => `${endpoint}/${folder}/files/${name}`;
  const request = async (name, options) => {
    const response = await fetch(file(name), options);
    return { response, body: Buffer.from(await response.arrayBuffer()) };
  };
  return { request, file, library, endpoint, filesystem, watcher };
}

test('UNC metadata HEAD never opens a PDF, even with the former startup hint', async t => {
  let revision;
  const catalog = { async book() { return { sizeBytes: 4, revision, fileRevision: revision, tag: 'current' }; } };
  const f = await fixture(t, { unc: true, queued: true, catalog });
  const source = path.join(f.library, 'one.pdf');
  await fs.writeFile(source, 'book');
  const current = await openLocalPdfVersion(f.filesystem.volume, source);
  revision = localPdfRevision(current.stat);
  await current.handle.close();
  const run = t.mock.method(f.filesystem.volume, 'run');
  const plain = await f.request('one.pdf', { method: 'HEAD' });
  assert.equal(plain.response.status, 200);
  assert.equal(run.mock.callCount(), 0);
  const hint = { method: 'HEAD', headers: { 'X-Pdfit-Open': '1' } };
  const prepared = await f.request('one.pdf', hint);
  assert.equal(prepared.response.status, 200);
  assert.equal(prepared.body.length, 0);
  assert.equal(run.mock.callCount(), 0);
  await fs.writeFile(source, 'replacement');
  assert.equal((await f.request('one.pdf?pageEditRevision=' + revision)).response.status, 409);
  assert.deepEqual(run.mock.calls.map(call => call.arguments[1]), [16_000, 16_000]);
  assert.equal((await f.request('one.pdf', hint)).response.status, 200);
});

test('PDF reads stream the current version, including ranges after a same-size replacement', async (t) => {
  const f = await fixture(t);
  const source = path.join(f.library, 'book.pdf');
  const original = Buffer.from('%PDF-123456789');
  await fs.writeFile(source, original);
  const fixedTime = new Date('2025-06-01T00:00:00Z');
  await fs.utimes(source, fixedTime, fixedTime);
  const first = await f.request('book.pdf', { headers: { Range: 'bytes=2-5' } });
  assert.equal(first.response.status, 206);
  assert.match(first.response.headers.get('Cache-Control'), /no-store/);
  assert.equal(first.response.headers.has('X-Pdfit-Cache'), false);
  assert.equal(first.response.headers.get('Content-Range'), `bytes 2-5/${original.length}`);
  assert.deepEqual(first.body, original.subarray(2, 6));

  assert.deepEqual((await f.request('book.pdf')).body, original);
  const etag = '"old"';
  const head = await f.request('book.pdf', { method: 'HEAD' });
  assert.equal(head.response.headers.get('Content-Length'), String(original.length));
  assert.equal(head.body.length, 0);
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
  assert.match(changed.response.headers.get('Cache-Control'), /no-store/);
  assert.deepEqual(changed.body, replacement);
  const current = await openLocalPdfVersion(f.filesystem.volume, source);
  await current.handle.close();
  const revisioned = await f.request(`book.pdf?pageEditRevision=${localPdfRevision(current.stat)}`,
    { headers: { Range: 'bytes=-4' } });
  assert.equal(revisioned.response.status, 206);
  assert.deepEqual(revisioned.body, replacement.subarray(-4));
  assert.equal((await f.request('book.pdf?pageEditRevision=obsolete')).response.status, 409);
});

test('a queued rename reads the original before and after the worker moves it', async (t) => {
  const f = await fixture(t, { queued: true });
  const original = path.join(f.library, 'old.pdf');
  await fs.writeFile(original, '%PDF-queued-rename');
  const rename = await fetch(`${f.endpoint}/files/rename`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder: 'Library', filename: 'old.pdf', newName: 'new.pdf' }),
  });
  assert.equal(rename.status, 200, await rename.text());
  assert.equal((await f.request('new.pdf')).body.toString(), '%PDF-queued-rename');
  await fs.rename(original, path.join(f.library, 'new.pdf'));
  const after = await f.request('new.pdf');
  assert.equal(after.body.toString(), '%PDF-queued-rename');
});

test('accepted deletion blocks reads while the worker still holds the original', async (t) => {
  const f = await fixture(t, { queued: true });
  const source = path.join(f.library, 'book.pdf');
  await fs.writeFile(source, '%PDF-queued');
  assert.equal((await f.request('book.pdf', { method: 'DELETE' })).response.status, 200);
  assert.equal(await fs.readFile(source, 'utf8'), '%PDF-queued');
  assert.equal((await f.request('book.pdf')).response.status, 404);
  assert.equal((await f.request('book.pdf', { headers: { Range: 'bytes=0-3' } })).response.status, 404);
});
