import assert from 'node:assert/strict';
import test from 'node:test';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildOutlinePdf } from './fixtures/outlinePdf.mjs';
import { DocumentLoadSource } from '../dist/front/viewer/documentLoadSource.js';
import { openPdfReader } from '../dist/front/viewer/openPdfReader.js';

test('PDFGPU transfer, PDF.js outline and text use a single revision and network read', async t => {
  const data = buildOutlinePdf({ outline: true });
  const url = '/api/folders/A/files/book.pdf?pageEditRevision=first';
  const network = t.mock.method(globalThis, 'fetch', async target => {
    assert.equal(target, url);
    return new Response(data, { headers: { 'Content-Length': String(data.length) } });
  });
  const life = new AbortController();
  const model = new DocumentLoadSource();
  const engine = { async open(buffer) {
    assert.deepEqual(new Uint8Array(buffer), data);
    structuredClone(buffer, { transfer: [buffer] });
  } };
  model.observeOpen(engine, url, life.signal);
  await engine.open(url, () => {});
  assert.equal(model.pdfSource(url + '2'), url + '2');
  const source = model.pdfSource(url);
  assert.ok(source instanceof Blob);
  for (const operation of ['outline', 'text']) {
    const task = openPdfReader(pdfjs, source, 512);
    try {
      const doc = await task.promise;
      if (operation === 'outline') assert.equal((await doc.getOutline())[0].title, 'Chapter 1');
      else assert.equal((await (await doc.getPage(2)).getTextContent()).items[0].str, 'p');
    } finally {
      await task.destroy();
    }
  }
  assert.equal(network.mock.callCount(), 1);
  life.abort();
  assert.equal(model.pdfSource(url), url);
});

test('PDFGPU retries the full PDF through two library cooldowns', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const data = buildOutlinePdf({ outline: true });
  const url = '/api/folders/A/files/book.pdf?pageEditRevision=first';
  let requests = 0;
  const network = t.mock.method(globalThis, 'fetch', async (target, options) => {
    assert.equal(target, url);
    assert.equal(options.cache, 'no-cache');
    if (++requests <= 2) return new Response(null, { status: 503, headers: { 'Retry-After': '15' } });
    return new Response(data, { headers: { 'X-Pdfit-Cache': 'disk' } });
  });
  const life = new AbortController();
  const model = new DocumentLoadSource();
  let opens = 0;
  const engine = { async open(buffer) {
    opens++;
    assert.deepEqual(new Uint8Array(buffer), data);
  } };
  model.observeOpen(engine, url, life.signal);
  const opening = engine.open(url);
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      await new Promise(setImmediate);
      assert.equal(network.mock.callCount(), attempt);
      t.mock.timers.tick(14_999);
      await new Promise(setImmediate);
      assert.equal(network.mock.callCount(), attempt);
      assert.equal(opens, 0);
      t.mock.timers.tick(1);
    }
    await opening;
    assert.equal(network.mock.callCount(), 3);
    assert.equal(opens, 1);
    assert.equal(model.getSource(), 'disk');
  } finally {
    life.abort();
  }
});

test('PDFGPU cancels a scheduled retry when its viewer closes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const url = '/api/folders/A/files/book.pdf?pageEditRevision=first';
  const network = t.mock.method(globalThis, 'fetch', async () => new Response(null, {
    status: 503, headers: { 'Retry-After': '15' },
  }));
  const life = new AbortController();
  const model = new DocumentLoadSource();
  const engine = { async open() { assert.fail('engine opened without a PDF'); } };
  model.observeOpen(engine, url, life.signal);
  const closed = assert.rejects(engine.open(url), { name: 'AbortError' });
  await new Promise(setImmediate);
  life.abort();
  await closed;
  t.mock.timers.tick(15_000);
  assert.equal(network.mock.callCount(), 1);
  assert.equal(model.pdfSource(url), url);
});

test('PDFGPU reports an error after five unsuccessful retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const url = '/api/folders/A/files/book.pdf?pageEditRevision=first';
  const network = t.mock.method(globalThis, 'fetch', async () => new Response(null, {
    status: 503, headers: { 'Retry-After': '15' },
  }));
  const model = new DocumentLoadSource();
  const engine = { async open() { assert.fail('engine opened without a PDF'); } };
  model.observeOpen(engine, url, new AbortController().signal);
  const failure = assert.rejects(engine.open(url), { status: 503 });
  for (let attempt = 1; attempt <= 5; attempt++) {
    await new Promise(setImmediate);
    assert.equal(network.mock.callCount(), attempt);
    t.mock.timers.tick(15_000);
  }
  await failure;
  assert.equal(network.mock.callCount(), 6);
});

test('PDFGPU does not retry a missing or changed revision', async t => {
  const url = '/api/folders/A/files/book.pdf?pageEditRevision=first';
  const model = new DocumentLoadSource();
  let status = 404;
  const network = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status }));
  const engine = { async open() { assert.fail('engine opened without a PDF'); } };
  model.observeOpen(engine, url, new AbortController().signal);
  await assert.rejects(engine.open(url), { status: 404 });
  status = 409;
  await assert.rejects(engine.open(url), { status: 409 });
  assert.equal(network.mock.callCount(), 2);
});
