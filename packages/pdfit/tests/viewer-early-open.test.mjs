import assert from 'node:assert/strict';
import test from 'node:test';
import { configurePdfitBrowserAccount } from '../dist/front/model/browserAccount.js';
import { openViewer, registerViewerWindow } from '../dist/front/viewer/openViewer.js';
import { DocumentLoadSource } from '../dist/front/viewer/documentLoadSource.js';

test('only a newly launched local viewer prepares its scoped file', async t => {
  const saved = new Map();
  let ack, timeout, blocked = false, navigated = false;
  const popup = {
    focus() {}, postMessage() {}, location: { replace() { navigated = true; } },
  };
  globalThis.window = {
    location: { origin: 'https://test.invalid' },
    open: () => blocked ? null : popup,
    addEventListener: (_, fn) => { ack = fn; }, removeEventListener() {},
    setTimeout: fn => { timeout = fn; },
    localStorage: { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v) },
  };
  t.after(() => { delete globalThis.window; });
  const sends = t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  configurePdfitBrowserAccount('test/account');
  const book = { folder: 'A/B', filename: 'one #1.pdf' };
  assert.equal(openViewer(book), true);
  assert.deepEqual(sends.mock.calls[0].arguments, [
    '/api/folders/A%2FB/files/one%20%231.pdf?pdfitAccount=test%2Faccount',
    { method: 'HEAD', cache: 'no-store', headers: { 'X-Pdfit-Open': '1' } },
  ]);
  openViewer({ ...book, driveFileId: 'remote' });
  openViewer({ ...book, sample: true });
  blocked = true;
  assert.equal(openViewer(book), false);
  blocked = false;
  registerViewerWindow(book.folder, book.filename);
  let command;
  popup.postMessage = message => { command = message; };
  openViewer(book);
  ack({ origin: window.location.origin, data: { type: 'pdfit-viewer-command-ack', requestId: command.requestId } });
  timeout();
  assert.equal(navigated, false);
  assert.equal(sends.mock.callCount(), 1);
  openViewer(book);
  timeout();
  assert.equal(navigated, true);
  assert.equal(sends.mock.callCount(), 2);
});

test('the request starts before GPU initialization and is consumed once with progress', async t => {
  const model = new DocumentLoadSource();
  const { signal } = new AbortController();
  const network = t.mock.method(globalThis, 'fetch', async () =>
    new Response('pdf', { headers: { 'Content-Length': '3', 'X-Pdfit-Cache': 'miss' } }));
  const engine = { async open(bytes) { return new TextDecoder().decode(bytes); } };
  model.start('/pdf', signal);
  model.start('/pdf', signal);
  assert.equal(network.mock.callCount(), 1);
  await new Promise(setImmediate);
  assert.equal(model.getDownloadProgress(), 34);
  model.observeOpen(engine, '/pdf', signal);
  const progress = [];
  assert.equal(await engine.open('/pdf', p => progress.push(p.loadedBytes)), 'pdf');
  assert.deepEqual(progress, [3]);
  assert.equal(model.getDownloadProgress(), 0);
  assert.equal(network.mock.callCount(), 1);
  assert.equal(model.getSource(), 'miss');
});

test('the viewer shows real bytes before the engine attaches and hands off a partial stream', async t => {
  const model = new DocumentLoadSource();
  const { signal } = new AbortController();
  let stream;
  const body = new ReadableStream({ start(controller) { stream = controller; } });
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { headers: { 'Content-Length': '4' } }));
  const first = new Promise(resolve => {
    const stop = model.subscribe(() => { stop(); resolve(model.getDownloadProgress()); });
  });
  model.start('/pdf', signal);
  assert.equal(model.getDownloadProgress(), 0);
  stream.enqueue(new Uint8Array([1, 2]));
  assert.equal(await first, 17);
  const engine = { async open(bytes) { return Array.from(new Uint8Array(bytes)); } };
  model.observeOpen(engine, '/pdf', signal);
  const progress = [];
  const opened = engine.open('/pdf', p => progress.push(p.loadedBytes));
  assert.deepEqual(progress, [2]);
  stream.enqueue(new Uint8Array([3, 4]));
  stream.close();
  assert.deepEqual(await opened, [1, 2, 3, 4]);
  assert.deepEqual(progress, [2, 4]);
});

test('a failed or abandoned early request cannot supply a later revision', async t => {
  const model = new DocumentLoadSource();
  const old = new AbortController(), current = new AbortController();
  const engine = { async open() { assert.fail('stale bytes reached the renderer'); } };
  const network = t.mock.method(globalThis, 'fetch', async url =>
    url === '/old' ? new Response('old') : new Response(null, { status: 409 }));
  model.start('/old', old.signal);
  model.start('/new', current.signal);
  old.abort();
  await new Promise(setImmediate);
  model.observeOpen(engine, '/new', current.signal);
  await assert.rejects(engine.open('/new'), { status: 409 });
  assert.equal(network.mock.callCount(), 2);
  assert.equal(model.pdfSource('/new'), '/new');
});
