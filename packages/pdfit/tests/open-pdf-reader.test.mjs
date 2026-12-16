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
