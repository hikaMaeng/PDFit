import assert from 'node:assert/strict';
import test from 'node:test';
import { ViewerOpeningModel } from '../dist/front/model/viewerOpening.js';
import { PageTextDocuments } from '../dist/front/viewer/text-selection/pageTextDocuments.js';

test('layout navigation precedes painting and each side of a spread becomes readable independently', () => {
  const model = new ViewerOpeningModel('/book?pageEditRevision=r', 'r');
  model.navigate(21);
  model.showChunks();
  assert.equal(model.locked, false);
  assert.equal(model.page, 21);
  assert.equal(model.isPainted(20), false);
  let updates = 0;
  const stop = model.subscribe(() => updates++);
  model.presented([19]);
  assert.equal(model.isPainted(19), true);
  assert.equal(model.isPainted(20), false);
  model.presented([19, 20]);
  model.presented([19, 20]);
  assert.equal(model.isPainted(20), true);
  assert.equal(updates, 2);
  model.presented([146]);
  assert.equal(model.isPainted(20), false);
  stop();
});

test('a missing chunk retains the current destination and cannot restart the same revision repeatedly', async t => {
  const model = new ViewerOpeningModel('/book?pageEditRevision=r', 'r');
  model.navigate(3);
  model.showChunks();
  model.fallback(82);
  model.fallback(1);
  assert.equal(model.locked, true);
  assert.equal(model.page, 82);
  assert.equal(model.useOriginal, true);
  model.presented([0]);
  assert.equal(model.isPainted(0), false);
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  await model.start(model.page, () => assert.fail('unexpected conflict'));
  model.complete();
  assert.equal(model.page, 82);
  assert.equal(model.isPainted(81), true);
  assert.equal(new ViewerOpeningModel('/book?pageEditRevision=s', 's').useOriginal, false);
});

test('an account mismatch in the original preview path is distinct from a stale revision', async t => {
  const model = new ViewerOpeningModel('/book?pageEditRevision=r', 'r');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'ACCOUNT_MISMATCH' }, { status: 409 }));
  let conflict;
  await model.start(1, code => { conflict = code; });
  assert.equal(conflict, 'ACCOUNT_MISMATCH');
});

test('selectable text shares received Blobs, uses local page numbers and retains two PDF.js documents', async () => {
  const chunks = [new Blob(['a']), new Blob(['bc']), new Blob(['def'])];
  const source = new PageTextDocuments({
    async textPage(index) {
      const start = index >= 31 ? 31 : index >= 17 ? 17 : 0;
      return { blob: chunks[start === 31 ? 2 : start === 17 ? 1 : 0], pageIndex: index - start };
    },
  });
  const closed = [];
  let opened = 0;
  const api = {
    PDFDataRangeTransport: class { constructor(length) { this.length = length; } },
    getDocument(options) {
      opened++;
      assert.equal(options.url, undefined);
      assert.equal(options.disableAutoFetch, true);
      const id = options.range.length;
      return { promise: Promise.resolve({ getPage: number => [id, number] }), async destroy() { closed.push(id); } };
    },
  };
  const { signal } = new AbortController();
  const read = async index => source.page(api, await source.locate(index, signal), signal);
  assert.deepEqual(await read(16), [1, 17]);
  assert.deepEqual(await read(17), [2, 1]);
  assert.deepEqual(await read(30), [2, 14]);
  assert.deepEqual(await read(16), [1, 17]);
  assert.equal(opened, 2);
  assert.deepEqual(await read(31), [3, 1]);
  assert.deepEqual(closed, [2]);
  source.dispose();
  assert.deepEqual(closed, [2, 1, 3]);
  await assert.rejects(read(0), { name: 'AbortError' });
});

test('late text requests are discarded after a jump or close, and original URLs retain global indexing', async () => {
  const ready = Promise.withResolvers();
  const source = new PageTextDocuments({ textPage: () => ready.promise });
  const jump = new AbortController();
  const pending = source.locate(23, jump.signal);
  jump.abort();
  ready.resolve({ blob: new Blob(), pageIndex: 3 });
  await assert.rejects(pending, { name: 'AbortError' });
  const { signal } = new AbortController();
  const late = source.locate(23, signal);
  source.dispose();
  await assert.rejects(late, { name: 'AbortError' });
  const legacy = new PageTextDocuments('/pdf');
  assert.deepEqual(await legacy.locate(23, signal), { source: '/pdf', number: 24 });
  legacy.dispose();
});
