import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import express from 'express';
import { protectAccountCache } from '../dist/server/runtime/browserCache.js';
import { createBookShareRouter } from '../dist/server/book-sharing/router.js';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'pdfit-validators-'));
  const app = express();
  app.use((req, res, next) => {
    protectAccountCache(req, res);
    if (req.get('X-Pdfit-Account') !== 'test') return res.status(409).json({ error: 'ACCOUNT_MISMATCH' });
    next();
  });
  let count = 1;
  app.get(['/api/tags', '/api/settings'], (_req, res) => res.json({ count }));
  const share = { digest: 'a'.repeat(64), versionId: 'v1' };
  await writeFile(path.join(root, share.digest + '.pdf'), '%PDF-example');
  let revoked = false;
  app.use('/api/book-sharing', createBookShareRouter({ accountId: 'test' }, {}, {
    find: async () => revoked ? undefined : share,
  }, root));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const get = (url, tag, extra) => fetch(base + url, {
    headers: { 'X-Pdfit-Account': 'test', 'Cache-Control': 'max-age=0', ...(tag && { 'If-None-Match': tag }), ...extra },
  });
  return { get, update: () => count++, revoke: () => { revoked = true; } };
}

test('account lists validate privately and settings and denials stay no-store', async t => {
  const f = await fixture(t);
  const first = await f.get('/api/tags');
  const tag = first.headers.get('ETag');
  assert.ok(tag);
  assert.match(first.headers.get('Vary'), /Cookie/);
  assert.match(first.headers.get('Vary'), /X-Pdfit-Account/);
  assert.match(first.headers.get('Cache-Control'), /^private, no-cache, must-revalidate$/);
  assert.equal((await f.get('/api/tags', tag)).status, 304);
  f.update();
  assert.equal((await f.get('/api/tags', tag)).status, 200);
  assert.match((await f.get('/api/settings')).headers.get('Cache-Control'), /no-store/);
  const rejected = await f.get('/api/tags', tag, { 'X-Pdfit-Account': 'other' });
  assert.equal(rejected.status, 409);
  assert.match(rejected.headers.get('Cache-Control'), /no-store/);
});

test('shared PDF checks the grant and version on every read', async t => {
  const f = await fixture(t);
  const url = '/api/book-sharing/books/12345678-1234-4321-8123-123456789abc/pdf';
  const first = await f.get(url);
  assert.equal(first.status, 200);
  assert.match(first.headers.get('Cache-Control'), /no-store/);
  const tag = '"old"';
  assert.equal((await f.get(url, tag)).status, 200);
  assert.equal((await f.get(url, undefined, { Range: 'bytes=1-3' })).status, 206);
  assert.equal((await f.get(url + '?version=v0', tag)).status, 409);
  f.revoke();
  assert.equal((await f.get(url, tag)).status, 404);
});

async function workerFixture() {
  const source = await readFile(new URL('../public/pdfit-cache.js', import.meta.url), 'utf8');
  const listeners = {};
  const storage = new Map();
  const calls = [];
  let state = 'v1';
  const origin = 'https://reader.test';
  const caches = {
    async open(name) {
      if (!storage.has(name)) storage.set(name, new Map());
      const data = storage.get(name);
      return {
        async match(k) { return data.get(k)?.clone(); },
        async put(k, response) { data.set(k, response); },
        async keys() { return [...data.keys()].map(url => ({ url })); },
        async delete(key) { return data.delete(key.url || key); },
      };
    },
    async delete(name) { storage.delete(name); },
  };
  vm.runInNewContext(source, {
    self: { location: { origin }, addEventListener(name, fn) { listeners[name] = fn; } },
    URL, Request, Headers, Response, crypto, TextEncoder, caches,
    fetch: async request => {
      const tag = request.headers.get('If-None-Match');
      calls.push(tag);
      if (state === 'offline') throw Error('offline');
      if (state === 'denied') return new Response(null, { status: 403 });
      const headers = { ETag: '"' + state + '"', 'Cache-Control': 'private, no-cache, must-revalidate',
        'Content-Type': 'application/json', 'Content-Length': '2' };
      if (tag === headers.ETag) return new Response(null, { status: 304, headers });
      return new Response(state, { headers });
    },
  });
  async function get(account = 'test', headers = {}, url = '/api/tags') {
    const request = new Request(origin + url, { headers: { 'X-Pdfit-Account': account, ...headers } });
    const waits = [];
    let response;
    listeners.fetch({ request, respondWith(p) { response = p; }, waitUntil(p) { waits.push(p); } });
    const value = await response;
    await Promise.all(waits);
    return value;
  }
  return { get, calls, storage, state(value) { state = value; }, purge() {
    listeners.message({ data: { purge: 'test' }, waitUntil() {} });
  } };
}

test('worker never serves bytes without current authorization, even on a warm hit', async () => {
  const f = await workerFixture();
  assert.equal(await (await f.get()).text(), 'v1');
  assert.equal(await (await f.get()).text(), 'v1');
  assert.deepEqual(f.calls, [null, '"v1"']);
  f.state('v2');
  assert.equal(await (await f.get()).text(), 'v2');
  assert.equal(await (await f.get('other')).text(), 'v2');
  assert.equal(f.calls.at(-1), null);
  f.state('offline');
  await assert.rejects(f.get(), /offline/);
  f.state('denied');
  assert.equal((await f.get()).status, 403);
  f.purge();
  assert.equal(f.storage.size, 1);
});

test('an evicted body needs an unconditional retry and ranges bypass the worker', async () => {
  const f = await workerFixture();
  assert.equal(await (await f.get('test', { 'X-Pdfit-Validator': '"v1"' })).text(), 'v1');
  assert.deepEqual(f.calls, ['"v1"', null]);
  assert.equal(await f.get('test', { Range: 'bytes=0-3' }), undefined);
  assert.equal(await f.get('test', {}, '/api/auth/get-session'), undefined);
  for (const url of ['/api/folders/Library/files/book.pdf', '/api/folders/Library/files/book.pdf?download=1',
    '/api/book-sharing/books/id/pdf', '/api/drive/mounts/id/pdf/book']) {
    assert.equal(await f.get('test', {}, url), undefined);
  }
});

test('validator hints survive a tab reset, stay bounded and clear on logout', async t => {
  const { startReadCache } = await import('../src/front/auth/cache.ts');
  function storage() {
    const data = new Map();
    return { data, getItem: key => data.get(key), setItem: (key, value) => data.set(key, value),
      removeItem: key => data.delete(key) };
  }
  const sessionStorage = storage();
  const localStorage = storage();
  const messages = [];
  const serviceWorker = { register: async () => {}, controller: { postMessage: message => messages.push(message) } };
  globalThis.window = { isSecureContext: true, crypto, sessionStorage, localStorage };
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: serviceWorker });
  t.after(() => { delete globalThis.window; delete navigator.serviceWorker; });
  const account = startReadCache('test');
  // No Promise for unvalidated reads. Awaiting even a resolved Promise defers the real fetch.
  for (const path of ['/api/ocr/page?pageIndex=102', '/api/search/book-content/page-ocr?folder=AI&filename=file.pdf&q=sample', '/api/folders/Library/files/book.pdf',
    '/api/book-sharing/books/id/pdf', '/api/drive/mounts/id/pdf/book']) {
    assert.equal(account.hint(new Request('https://reader.test' + path), new Headers()), undefined);
  }
  const request = i => new Request('https://reader.test/api/viewer-state/Books/private-' + i + '.pdf');
  for (let i = 0; i < 140; ++i) {
    const save = await account.hint(request(i), new Headers());
    save(new Response('{} ', { headers: { ETag: '"' + i + '"', 'Content-Type': 'application/json',
      'Content-Length': '3', 'Cache-Control': 'private, no-cache, must-revalidate' } }));
  }
  for (const [tier, limit] of [[sessionStorage, 32], [localStorage, 128]]) {
    const [value] = tier.data.values();
    assert.equal(Object.keys(JSON.parse(value)).length, limit);
    assert.equal(value.includes('private-'), false);
  }
  sessionStorage.data.clear();
  const headers = new Headers();
  await account.hint(request(139), headers);
  assert.equal(headers.get('X-Pdfit-Validator'), '"139"');
  account.close();
  assert.equal(localStorage.data.size, 0);
  assert.deepEqual(messages, [{ purge: 'test' }]);
});
