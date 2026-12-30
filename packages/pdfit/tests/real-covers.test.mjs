import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import sharp from 'sharp';
import {
  MAX_COVER_IMAGE_BYTES,
  downloadCoverImage,
  isAllowedCoverImageUrl,
  parseOpenLibraryCoverCandidates,
  parseYes24CoverCandidates,
  sniffCoverImageType,
} from '../dist/server/covers/coverSources.js';
import { catalogCover, createCoverOverrideStore } from '../dist/server/covers/coverOverrideStore.js';
import { createCoversRouter } from '../dist/server/routes/covers.js';
import { createFoldersRouter } from '../dist/server/routes/folders.js';
import { createFilesystemService } from '../dist/server/services/filesystem.js';

// A JPEG large enough to pass the placeholder check: SOI marker plus padding.
const jpeg = (fill = 0x11, size = 4096) => { const bytes = Buffer.alloc(size, fill); bytes[0] = 0xff; bytes[1] = 0xd8; bytes[2] = 0xff; return bytes; };
const largeCover = () => sharp({ create: { width: 600, height: 1200, channels: 3, background: '#aa3322' } }).jpeg().toBuffer();

test('thumbnail URLs bypass immutable images cached at the previous size', async () => {
  const { withCoverVersion } = await import('../dist/front/api/covers.js?size');
  assert.equal(withCoverVersion('/thumbnail?v=1-2', 'A', 'book.pdf'), '/thumbnail?v=1-2&thumb=180x240');
  assert.equal(withCoverVersion('/thumbnail', 'A', 'book.pdf'), '/thumbnail?thumb=180x240');
});

test('local cover controls survive slow lists, gateway timeouts and malformed responses', async (t) => {
  const covers = await import('../dist/front/api/covers.js?availability');
  const pending = Promise.withResolvers();
  const request = t.mock.method(globalThis, 'fetch', () => pending.promise);
  const first = covers.loadCoverOverrides();
  assert.equal(covers.coversAvailable(), true);
  pending.resolve(new Response(null, { status: 504 }));
  await first;
  assert.equal(covers.coversAvailable(), true);
  request.mock.mockImplementation(async () => new Response('gateway error'));
  await covers.loadCoverOverrides();
  assert.equal(covers.coversAvailable(), true);
  request.mock.mockImplementation(async () => new Response(null, { status: 404 }));
  await covers.loadCoverOverrides();
  assert.equal(covers.coversAvailable(), false);
});

test('a delayed list cannot undo a cover change or restore made after the request started', async (t) => {
  const covers = await import('../dist/front/api/covers.js?edits');
  const pending = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.method === 'PUT') return Response.json({ version: 'new' });
    if (options.method === 'DELETE') return new Response(null, { status: 204 });
    return pending.promise;
  });
  const list = covers.loadCoverOverrides();
  await covers.applyLocalCover('A', 'one.pdf', new File([], 'one.png'), 'upload', 'One');
  await covers.restoreCover('A', 'two.pdf');
  pending.resolve(Response.json({ overrides: ['one.pdf', 'two.pdf', 'three.pdf'].map(filename =>
    ({ folder: 'A', filename, version: 'old' })) }));
  await list;
  assert.equal(covers.coverVersion('A', 'one.pdf'), 'new');
  assert.equal(covers.coverVersion('A', 'two.pdf'), undefined);
  assert.equal(covers.coverVersion('A', 'three.pdf'), 'old');
});

test('cover listing reads multiple batches and skips invalid and unrelated files', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-cover-list-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = createCoverOverrideStore(dir);
  const files = Array.from({ length: 19 }, (_, i) => i + '.pdf');
  for (const name of files) {
    await store.set('A', name, { bytes: jpeg(), type: 'image/jpeg' }, { source: 'upload', title: name });
  }
  await fs.writeFile(path.join(dir, '0'.repeat(40) + '.json'), '{');
  assert.deepEqual((await store.list()).map(record => record.filename).sort(), files.sort());
});

function fakeFetch(routes) {
  const calls = [];
  const request = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, redirect: init.redirect });
    const route = routes[url];
    if (!route) return new Response('not found', { status: 404 });
    return typeof route === 'function' ? route() : route;
  };
  return { request, calls };
}

test('YES24 search HTML yields XL cover candidates with title scores', () => {
  const html = `
    <img class="lazy" data-original="https://image.yes24.com/goods/196209093/L" src="https://image.yes24.com/momo/Noimg_L.jpg" border="0" alt="클린 코드">
    <img class="lazy" data-original="https://image.yes24.com/goods/196209093/L" alt="클린 코드">
    <img class="lazy" data-original="https://image.yes24.com/goods/114667254/L" alt="파이썬 클린 코드 2nd Edition">
    <img class="lazy" data-original="https://image.yes24.com/goods/1/L" alt="">`;
  const candidates = parseYes24CoverCandidates(html, '클린 코드', 8);
  assert.equal(candidates.length, 2, 'duplicates and untitled images are skipped');
  assert.deepEqual(candidates[0], {
    source: 'YES24', title: '클린 코드',
    imageUrl: 'https://image.yes24.com/goods/196209093/XL',
    pageUrl: 'https://www.yes24.com/product/goods/196209093', score: 1,
  });
  assert.ok(candidates[1].score < 1);
});

test('Open Library payload yields only works with a cover id', () => {
  const candidates = parseOpenLibraryCoverCandidates({ docs: [
    { title: 'Clean Code', author_name: ['Robert C. Martin'], cover_i: 8065615, key: '/works/OL17618370W' },
    { title: 'No cover', author_name: ['Someone'] },
    { title: 'Bad id', cover_i: -1 },
  ] }, 'Clean Code', 8);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].imageUrl, 'https://covers.openlibrary.org/b/id/8065615-L.jpg');
  assert.equal(candidates[0].pageUrl, 'https://openlibrary.org/works/OL17618370W');
  assert.equal(candidates[0].authors, 'Robert C. Martin');
  assert.equal(parseOpenLibraryCoverCandidates(null, 'x', 8).length, 0);
});

test('only HTTPS cover hosts are accepted', () => {
  assert.equal(isAllowedCoverImageUrl('https://image.yes24.com/goods/1/XL'), true);
  assert.equal(isAllowedCoverImageUrl('https://covers.openlibrary.org/b/id/1-L.jpg'), true);
  assert.equal(isAllowedCoverImageUrl('https://ia802809.us.archive.org/view_archive.php?x=1'), true);
  assert.equal(isAllowedCoverImageUrl('http://image.yes24.com/goods/1/XL'), false, 'plain HTTP');
  assert.equal(isAllowedCoverImageUrl('https://example.com/a.jpg'), false, 'other host');
  assert.equal(isAllowedCoverImageUrl('https://image.yes24.com.evil.test/a.jpg'), false, 'suffix trick');
  assert.equal(isAllowedCoverImageUrl('https://user:pw@image.yes24.com/a.jpg'), false, 'credentials');
  assert.equal(isAllowedCoverImageUrl('https://image.yes24.com:8443/a.jpg'), false, 'non-default port');
  assert.equal(isAllowedCoverImageUrl('https://127.0.0.1/a.jpg'), false, 'loopback');
});

test('image type is decided by leading bytes', () => {
  assert.equal(sniffCoverImageType(jpeg()), 'image/jpeg');
  assert.equal(sniffCoverImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])), 'image/png');
  assert.equal(sniffCoverImageType(Buffer.from('RIFF0000WEBPVP8 ', 'latin1')), 'image/webp');
  assert.equal(sniffCoverImageType(Buffer.from('<html>')), null);
});

test('download follows allowed redirects and checks every hop', async () => {
  const chain = fakeFetch({
    'https://covers.openlibrary.org/b/id/1-L.jpg': new Response(null, { status: 302, headers: { location: 'https://archive.org/download/x.jpg' } }),
    'https://archive.org/download/x.jpg': new Response(null, { status: 302, headers: { location: 'https://ia1.us.archive.org/x.jpg' } }),
    'https://ia1.us.archive.org/x.jpg': () => new Response(jpeg(), { status: 200, headers: { 'content-type': 'image/jpeg' } }),
  });
  const image = await downloadCoverImage('https://covers.openlibrary.org/b/id/1-L.jpg', { request: chain.request });
  assert.equal(image.type, 'image/jpeg');
  assert.equal(image.finalUrl, 'https://ia1.us.archive.org/x.jpg');
  assert.ok(chain.calls.every((call) => call.redirect === 'manual'), 'redirects are followed by hand');

  const escape = fakeFetch({ 'https://image.yes24.com/goods/1/XL': new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } }) });
  await assert.rejects(downloadCoverImage('https://image.yes24.com/goods/1/XL', { request: escape.request }), /not allowed/);
  assert.equal(escape.calls.length, 1, 'the disallowed hop is never requested');

  const html = fakeFetch({ 'https://image.yes24.com/goods/2/XL': () => new Response('<html>'.repeat(400), { status: 200 }) });
  await assert.rejects(downloadCoverImage('https://image.yes24.com/goods/2/XL', { request: html.request }), /not a JPEG/);

  const tiny = fakeFetch({ 'https://image.yes24.com/goods/3/XL': () => new Response(jpeg(0x11, 200), { status: 200 }) });
  await assert.rejects(downloadCoverImage('https://image.yes24.com/goods/3/XL', { request: tiny.request }), /placeholder/);
});

test('override store keeps one image per file and supports restore and move', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-covers-'));
  try {
    const store = createCoverOverrideStore(root);
    const meta = { source: 'YES24', title: 'T', imageUrl: 'https://image.yes24.com/goods/1/XL' };
    const [first, second] = await Promise.all([
      store.set('A', 'book.pdf', { bytes: jpeg(0x11), type: 'image/jpeg' }, meta),
      store.set('A', 'book.pdf', { bytes: jpeg(0x22), type: 'image/jpeg' }, { source: 'clipboard', title: 'Pasted cover' }),
    ]);
    assert.notEqual(first.version, second.version);
    const images = (await fs.readdir(root)).filter((name) => name.endsWith('.jpg'));
    assert.equal(images.length, 1, 'replacing deletes the previous image');
    const current = await store.get('A', 'book.pdf');
    assert.equal(current.version, second.version);
    assert.equal(current.source, 'clipboard');
    assert.equal((await fs.readFile(current.path))[5], 0x22);
    assert.deepEqual((await store.list()).map((item) => [item.folder, item.filename]), [['A', 'book.pdf']]);

    assert.equal(await store.move({ folder: 'A', filename: 'book.pdf' }, { folder: 'B', filename: 'book.pdf' }), true);
    assert.equal(await store.get('A', 'book.pdf'), null);
    assert.ok(await store.get('B', 'book.pdf'));

    assert.equal(await store.remove('B', 'book.pdf'), true);
    assert.equal(await store.get('B', 'book.pdf'), null);
    assert.deepEqual(await fs.readdir(root), [], 'restore leaves nothing behind');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a warm thumbnail skips the cover store until a cover change', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-validators-'));
  const app = express();
  const thumb = path.join(root, 'demo.v1.jpg');
  await fs.writeFile(thumb, 'image');
  let hits = 0;
  let override;
  const { ThumbnailValidators } = await import('../dist/server/thumbnails/validators.js');
  const validators = new ThumbnailValidators(async () => ({ modified_at: new Date(123).toISOString(), size: 45 }));
  const router = createFoldersRouter(createFilesystemService(root, 'Library'),
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { find: async () => thumb, resolve: async () => ({ state: 'queued' }) },
    { get: async () => { hits++; return override; } },
    undefined, undefined, undefined, undefined, undefined, validators);
  app.use('/api/folders', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  const get = (url, tag) => fetch('http://127.0.0.1:' + server.address().port + url,
    { headers: tag ? { 'If-None-Match': tag } : {} });
  const url = '/api/folders/Library/files/book.pdf/thumbnail?v=123-45';
  const first = await get(url);
  assert.equal(await first.text(), 'image');
  const tag = first.headers.get('ETag');
  const hit = await get(url, tag);
  assert.equal(hit.status, 304);
  assert.equal(hit.headers.get('ETag'), tag);
  assert.equal(hits, 1);
  assert.equal((await get(url + '1', tag)).status, 202);
  override = { version: 'edited', path: thumb, type: 'image/jpeg' };
  validators.invalidate();
  const edited = await get(url, tag);
  assert.equal(edited.status, 200);
  assert.notEqual(edited.headers.get('ETag'), tag);
});

// The catalog is shared through the database, the image is a file of one installation's disk.
test('a cover whose image is missing on this disk falls back to the rendered page', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-cover-stand-in-'));
  const rendered = path.join(root, 'demo.v1.jpg');
  await fs.writeFile(rendered, 'first page');
  const store = createCoverOverrideStore(path.join(root, 'covers'));
  const record = { folder: 'Library', filename: 'book.pdf', version: 'abc', type: 'image/png', source: 'upload', title: 'T', at: '' };
  let state = 'ready';
  const thumbnails = {
    find: async () => state === 'ready' ? rendered : null,
    resolve: async () => state === 'ready' ? { state, path: rendered } : { state },
  };
  const { ThumbnailValidators } = await import('../dist/server/thumbnails/validators.js');
  const validators = new ThumbnailValidators(async () => ({ modified_at: new Date(123).toISOString(), size: 45 }));
  const app = express();
  app.use('/api/folders', createFoldersRouter(createFilesystemService(root, 'Library'),
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    thumbnails, store, undefined, undefined, undefined, undefined, undefined,
    validators, { cover: async () => record }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/api/folders/Library/files/book.pdf/thumbnail';
  const get = (query, tag) => fetch(url + query, { headers: tag ? { 'If-None-Match': tag } : {} });

  let tag;
  for (const query of ['?v=123-45&c=abc', '?c=abc']) {
    const standIn = await get(query);
    assert.equal(standIn.status, 200, query);
    assert.equal(await standIn.text(), 'first page', query);
    assert.equal(standIn.headers.get('content-type'), 'image/jpeg', query);
    assert.equal(standIn.headers.get('cache-control'), 'no-cache', 'the stand-in is never pinned under the cover URL');
    tag = standIn.headers.get('etag');
    assert.equal((await get(query, tag)).status, 304, query);
  }

  for (const [next, status] of [['queued', 202], ['missing', 404]]) {
    state = next;
    const response = await get('?v=123-45&c=abc');
    assert.equal(response.status, status);
    assert.match(response.headers.get('content-type'), /^application\/json/, 'no image header is left over');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { state: next });
  }

  state = 'ready';
  await fs.mkdir(store.root);
  await fs.writeFile(catalogCover(store.root, record).path, 'real cover');
  const restored = await get('?v=123-45&c=abc', tag);
  assert.equal(restored.status, 200, 'the stand-in tag was not remembered as the cover');
  assert.equal(await restored.text(), 'real cover');
  assert.match(restored.headers.get('cache-control'), /immutable/);
});

test('API applies a cover, serves it as the thumbnail with the c version, and restores', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-covers-api-'));
  const booksRoot = path.join(base, 'books');
  try {
    await fs.mkdir(path.join(booksRoot, 'Shelf'), { recursive: true });
    await fs.writeFile(path.join(booksRoot, 'Shelf', 'clean code.pdf'), '%PDF-1.4\n');
    const filesystem = createFilesystemService(booksRoot, 'Library');
    const store = createCoverOverrideStore(path.join(base, 'thumbnails', 'covers'));
    const cover = await largeCover();
    const { request } = fakeFetch({ 'https://image.yes24.com/goods/196209093/XL': () => new Response(cover, { status: 200 }) });
    const events = [];
    const rendered = path.join(base, 'rendered.jpg');
    await fs.writeFile(rendered, jpeg(0x44));
    const thumbnails = { find: async () => null, resolve: async () => ({ state: 'ready', path: rendered }) };

    const app = express();
    app.use(express.json());
    app.use('/api/covers', createCoversRouter({ filesystem, store, request, notifyChange: (event) => events.push(event) }));
    app.use('/api/folders', createFoldersRouter(filesystem, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, thumbnails, store));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const thumbnailUrl = `${origin}/api/folders/Shelf/files/${encodeURIComponent('clean code.pdf')}/thumbnail`;
    try {
      const before = Buffer.from(await (await fetch(thumbnailUrl)).arrayBuffer());
      assert.equal(before[5], 0x44, 'rendered first page before replacement');

      const rejected = await fetch(`${origin}/api/covers`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: 'Shelf', filename: 'clean code.pdf', imageUrl: 'https://example.com/x.jpg', source: 'YES24', title: 'x' }) });
      assert.equal(rejected.status, 400, 'a host outside the list is refused before any download');
      const missing = await fetch(`${origin}/api/covers`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: 'Shelf', filename: 'nope.pdf', imageUrl: 'https://image.yes24.com/goods/196209093/XL', source: 'YES24', title: 'x' }) });
      assert.equal(missing.status, 404);

      const applied = await fetch(`${origin}/api/covers`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: 'Shelf', filename: 'clean code.pdf', imageUrl: 'https://image.yes24.com/goods/196209093/XL', source: 'YES24', title: '클린 코드' }) });
      assert.equal(applied.status, 200);
      const { version } = await applied.json();
      assert.deepEqual(events, ['covers-changed'], 'a cover change is not a library change: no folder reload');

      const listed = await (await fetch(`${origin}/api/covers`)).json();
      assert.deepEqual(listed.overrides.map((item) => [item.folder, item.filename, item.version]), [['Shelf', 'clean code.pdf', version]]);

      const unversioned = await fetch(thumbnailUrl);
      assert.equal(unversioned.headers.get('cache-control'), 'no-cache');
      const delivered = Buffer.from(await unversioned.arrayBuffer());
      const info = await sharp(delivered).metadata();
      assert.deepEqual([info.format, info.width, info.height], ['jpeg', 120, 240]);
      assert.ok(delivered.length < cover.length);
      const versioned = await fetch(`${thumbnailUrl}?v=1-1&c=${version}`);
      assert.match(versioned.headers.get('cache-control'), /immutable/);

      const restored = await fetch(`${origin}/api/covers?folder=Shelf&filename=${encodeURIComponent('clean code.pdf')}`, { method: 'DELETE' });
      assert.deepEqual(await restored.json(), { removed: true });
      const after = Buffer.from(await (await fetch(thumbnailUrl)).arrayBuffer());
      assert.equal(after[5], 0x44, 'restoring brings back the rendered page');
    } finally {
      server.close();
    }
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('apply uses the index when the library volume is unreachable and reuses the previewed image', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-covers-offline-'));
  try {
    // The books root does not exist on disk: the volume is down. Only the index knows the file.
    const filesystem = createFilesystemService(path.join(base, 'books'), 'Library');
    await fs.rm(path.join(base, 'books'), { recursive: true, force: true });
    const store = createCoverOverrideStore(path.join(base, 'thumbnails', 'covers'));
    const cover = await sharp({ create: { width: 600, height: 900, channels: 4, background: '#00559988' } }).png().toBuffer();
    const { request, calls } = fakeFetch({ 'https://image.yes24.com/goods/1/XL': () => new Response(cover, { status: 200 }) });
    const app = express();
    app.use(express.json());
    app.use('/api/covers', createCoversRouter({ filesystem, store, request, hasFile: async (folder, filename) => folder === 'Library' && filename === '가비지.pdf' }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const imageUrl = 'https://image.yes24.com/goods/1/XL';
    try {
      const preview = await fetch(`${origin}/api/covers/preview?url=${encodeURIComponent(imageUrl)}`);
      assert.equal(preview.status, 200);
      assert.equal(preview.headers.get('content-type'), 'image/jpeg');
      const staged = Buffer.from(await preview.arrayBuffer());
      assert.equal((await sharp(staged).metadata()).format, 'jpeg');
      assert.equal((await sharp(staged).metadata()).height, 240);
      const body = JSON.stringify({ folder: 'Library', filename: '가비지.pdf', imageUrl, source: 'YES24', title: '가비지' });
      const applied = await fetch(`${origin}/api/covers`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
      assert.equal(applied.status, 200, 'the index, not the unreachable disk, decides that the file exists');
      assert.deepEqual(await fs.readFile((await store.get('Library', '가비지.pdf')).path), staged);
      assert.equal(calls.filter((call) => call.url === imageUrl).length, 1, 'the previewed image is not downloaded again');
      const unknown = await fetch(`${origin}/api/covers`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: body.replace('가비지.pdf', '없음.pdf') });
      assert.equal(unknown.status, 404);
    } finally {
      server.close();
    }
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('local cover API saves supported bytes and rejects invalid, oversized and missing inputs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-local-cover-'));
  const store = createCoverOverrideStore(dir);
  const app = express();
  const events = [];
  app.use(express.json({ limit: '20mb' }));
  app.use('/api/covers', createCoversRouter({
    filesystem: createFilesystemService(dir, 'Library'),
    store,
    hasFile: async (folder, filename) => folder === 'A B&' && filename === '표지 #1.pdf',
    notifyChange: (event) => events.push(event),
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/api/covers`;
  const send = (body, overrides = {}, type = 'application/octet-stream') => fetch(`${endpoint}/image?${new URLSearchParams({
    folder: 'A B&', filename: '표지 #1.pdf', source: 'clipboard', title: '표지 이미지', ...overrides,
  })}`, { method: 'PUT', body, headers: { 'Content-Type': type } });
  const create = { width: 12, height: 16, channels: 3, background: '#105faf' };
  try {
    const png = await sharp({ create }).png().toBuffer();
    assert.equal((await send(png, { filename: 'missing.pdf' })).status, 404);
    assert.equal((await send(png, { source: 'YES24' })).status, 400);
    assert.equal((await send(png, {}, 'image/png')).status, 415);
    assert.equal((await send(Buffer.from('<svg/>'))).status, 400);
    assert.equal((await send(png.subarray(0, 32))).status, 400);
    assert.equal((await send(Buffer.alloc(MAX_COVER_IMAGE_BYTES + 1))).status, 413);
    const tooManyPixels = await sharp({ create: { ...create, width: 6001, height: 4000 } }).png().toBuffer();
    assert.equal((await send(tooManyPixels)).status, 400);
    assert.deepEqual(events, []);
    assert.deepEqual(await store.list(), []);

    for (const [format, source] of [['png', 'clipboard'], ['jpeg', 'upload'], ['webp', 'upload']]) {
      const bytes = await sharp({ create }).toFormat(format).toBuffer();
      const response = await send(bytes, { source });
      assert.equal(response.status, 200);
      const record = await store.get('A B&', '표지 #1.pdf');
      assert.deepEqual(await response.json(), {
        folder: 'A B&', filename: '표지 #1.pdf', version: record.version, source, title: '표지 이미지',
      });
      assert.equal(record.type, format === 'png' ? 'image/jpeg' : `image/${format}`);
      assert.equal(record.imageUrl, undefined);
      const stored = await fs.readFile(record.path);
      if (format === 'png') {
        assert.equal(path.extname(record.path), '.jpg');
        const meta = await sharp(stored).metadata();
        assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', 12, 16]);
      } else assert.deepEqual(stored, bytes);
    }
    assert.deepEqual(events, ['covers-changed', 'covers-changed', 'covers-changed']);
    const transparent = await sharp({ create: { ...create, channels: 4, background: '#00000000' } }).png().toBuffer();
    assert.equal((await send(transparent)).status, 200);
    const flattened = await fs.readFile((await store.get('A B&', '표지 #1.pdf')).path);
    assert.equal((await sharp(flattened).metadata()).hasAlpha, false);
    assert.ok((await sharp(flattened).raw().toBuffer()).every(value => value >= 253));
    for (const format of ['jpeg', 'png', 'webp']) {
      const large = sharp({ create: { ...create, width: 800, height: 400 } });
      if (format === 'jpeg') large.withMetadata({ orientation: 6 });
      const response = await send(await large.toFormat(format).toBuffer(), { source: 'upload' });
      assert.equal(response.status, 200);
      const saved = await sharp(await fs.readFile((await store.get('A B&', '표지 #1.pdf')).path)).metadata();
      assert.equal(saved.format, format === 'png' ? 'jpeg' : format);
      assert.deepEqual([saved.width, saved.height], format === 'jpeg' ? [120, 240] : [180, 90]);
    }
    const listed = await (await fetch(endpoint)).json();
    assert.equal(listed.overrides.length, 1);
    assert.equal(listed.overrides[0].source, 'upload');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('candidate search can ask one site, so the fast site is not held back by the slow one', async () => {
  const { findBookCoverCandidates } = await import('../dist/server/covers/coverSources.js');
  const calls = [];
  const request = async (input) => {
    const url = String(input);
    calls.push(new URL(url).hostname);
    if (url.includes('yes24.com')) return new Response('<img class="lazy" data-original="https://image.yes24.com/goods/1/L" alt="클린 코드">', { status: 200 });
    return new Promise(() => undefined);
  };
  const only = await findBookCoverCandidates('클린 코드', { request, sources: ['YES24'] });
  assert.deepEqual(calls, ['www.yes24.com'], 'Open Library is not called');
  assert.equal(only.candidates.length, 1);
  assert.deepEqual(only.failedSources, []);
});

test('previewed candidates are staged on disk: a restart or memory pressure never downloads them again', async () => {
  const { createCoverImageCache } = await import('../dist/server/covers/coverImageCache.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-cover-staging-'));
  try {
    let downloads = 0;
    const download = async (url) => { downloads += 1; return { bytes: jpeg(downloads), type: 'image/jpeg', finalUrl: url }; };
    const first = createCoverImageCache(download, { dir });
    const url = 'https://image.yes24.com/goods/9/XL';
    const [a, b] = await Promise.all([first.get(url), first.get(url)]);
    assert.equal(downloads, 1, 'concurrent previews share one download');
    assert.equal(a.bytes[5], b.bytes[5]);
    // A new cache over the same directory is a restarted server.
    const restarted = createCoverImageCache(download, { dir });
    const staged = await restarted.get(url);
    assert.equal(downloads, 1, 'the staged file is reused after a restart');
    assert.equal(staged.bytes[5], a.bytes[5]);
    assert.equal(staged.type, 'image/jpeg');

    // Past the lifetime the file is stale: downloaded again, and the stale one is pruned.
    const later = createCoverImageCache(download, { dir, ttlMs: 1000, now: () => Date.now() + 5000 });
    await later.get(url);
    assert.equal(downloads, 2);

    // Bounded: only the newest maxEntries stay.
    const bounded = createCoverImageCache(download, { dir, maxEntries: 2 });
    for (const id of [1, 2, 3, 4]) { await bounded.get(`https://image.yes24.com/goods/${id}/XL`); await new Promise((resolve) => setTimeout(resolve, 15)); }
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok((await fs.readdir(dir)).filter((name) => /\.jpg$/.test(name)).length <= 2, 'the oldest staged images are removed');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
