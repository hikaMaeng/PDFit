import assert from 'node:assert/strict';
import test from 'node:test';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildOutlinePdf } from './fixtures/outlinePdf.mjs';
import { fetchChunkManifest } from '../dist/front/viewer/chunks/http.js';
import { openPdfReader } from '../dist/front/viewer/openPdfReader.js';

test('PDF.js reads an outline and text from a Blob', async () => {
  const source = new Blob([buildOutlinePdf({ outline: true })]);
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
});

test('PDFGPU retries the manifest through two library cooldowns', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const url = '/api/folders/A/files/book.pdf?pageEditRevision=first';
  let requests = 0;
  const network = t.mock.method(globalThis, 'fetch', async (target, options) => {
    assert.match(target, /chunks\/manifest/);
    assert.equal(options.cache, 'no-cache');
    if (++requests <= 2) return new Response(null, { status: 503, headers: { 'Retry-After': '15' } });
    return Response.json({ revision: 'first', generation: '1'.repeat(64), pageCount: 1, chunkSize: 20,
      chunks: [{id: 1, start: 1, end: 1}], pages: [{index: 0, widthPts: 10, heightPts: 20, rotation: 0}] });
  });
  const life = new AbortController();
  const opening = fetchChunkManifest(url, life.signal, assert.fail);
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      await new Promise(setImmediate);
      assert.equal(network.mock.callCount(), attempt);
      t.mock.timers.tick(14_999);
      await new Promise(setImmediate);
      assert.equal(network.mock.callCount(), attempt);
      t.mock.timers.tick(1);
    }
    await opening;
    assert.equal(network.mock.callCount(), 3);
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
  const closed = assert.rejects(fetchChunkManifest(url, life.signal, assert.fail), { name: 'AbortError' });
  await new Promise(setImmediate);
  life.abort();
  await closed;
  t.mock.timers.tick(15_000);
  assert.equal(network.mock.callCount(), 1);
});

test('PDFGPU reports an error after five unsuccessful retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const url = '/api/folders/A/files/book.pdf?pageEditRevision=first';
  const network = t.mock.method(globalThis, 'fetch', async () => new Response(null, {
    status: 503, headers: { 'Retry-After': '15' },
  }));
  const failure = assert.rejects(fetchChunkManifest(url, new AbortController().signal, assert.fail), { status: 503 });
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
  let status = 404;
  const network = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status }));
  await assert.rejects(fetchChunkManifest(url, new AbortController().signal, assert.fail), { status: 404 });
  status = 409;
  await assert.rejects(fetchChunkManifest(url, new AbortController().signal, assert.fail), { status: 409 });
  assert.equal(network.mock.callCount(), 2);
});
