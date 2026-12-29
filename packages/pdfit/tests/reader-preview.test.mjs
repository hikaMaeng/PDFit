import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { pageOcrModel } from '../dist/front/model/pageOcr.js';
import { PageOcrPreview } from '../dist/front/model/pageOcrPreview.js';
import { OutlineModel } from '../dist/front/viewer/outlineModel.js';

const book = { folder: 'AI', filename: 'book.pdf', revision: 'pdf1' };
const page = { ...book, page: 103 };
const saved = { pageIndex: 102, pageCount: 132, revision: 'a'.repeat(64), text: 'Saved',
  cached: true, source: 'text-layer', durationMs: 1 };
const entries = [{ key: 'c', title: 'Chapter', page: 103, depth: 0 }];

test('a warm page opens synchronously and revalidates without replacing a draft', async t => {
  const model = new pageOcrModel.constructor();
  t.after(model.close);
  const fresh = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', url => url.includes('/speech/')
    ? Promise.resolve(Response.json({ sentences: null, scriptRevision: null })) : fresh.promise);
  model.preview.remember(page, saved);
  assert.equal(model.preview.read({ ...page, revision: 'pdf2' }), undefined);
  assert.equal(model.preview.read({ ...page, folder: 'B' }), undefined);
  assert.equal(model.preview.read({ ...page, page: 104 }), undefined);
  model.open(book.folder, book.filename, 103, 132, book.revision);
  assert.equal(model.state.result.text, 'Saved');
  model.edit();
  model.changeDraft('Local');
  fresh.resolve(Response.json({ ...saved, text: 'New', revision: 'b'.repeat(64) }));
  await settle();
  assert.equal(model.state.draft, 'Local');
  assert.equal(model.preview.read(page), undefined);
});

test('preview only reads the settled page, drops late results and invalidates while closed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const model = new pageOcrModel.constructor();
  const pending = Promise.withResolvers();
  const requests = [];
  t.mock.method(globalThis, 'fetch', (url, options) => {
    requests.push([url, options]);
    return pending.promise;
  });
  model.preview.schedule({ ...page, page: 102 });
  model.preview.schedule(page);
  t.mock.timers.tick(250);
  assert.equal(requests.length, 1);
  assert.match(requests[0][0], /pageIndex=102$/);
  assert.equal(requests[0][1].method ?? 'GET', 'GET');
  model.invalidate({ ...book, pageIndex: 102, revision: null });
  assert.equal(requests[0][1].signal.aborted, true);
  pending.resolve(Response.json(saved));
  await settle();
  assert.equal(model.preview.read(page), undefined);
  model.preview.remember(page, saved);
  model.invalidate({ ...book, pageIndex: 102, revision: null });
  assert.equal(model.preview.read(page), undefined);
});

test('OCR preview keeps only three validated pages and never caches a miss', () => {
  const preview = new PageOcrPreview();
  for (let i = 0; i < 4; i++) preview.remember({ ...page, page: 103 + i }, { ...saved, pageIndex: 102 + i });
  assert.equal(preview.read(page), undefined);
  preview.remember(page, null);
  assert.equal(preview.read(page), undefined);
  preview.forget(book);
  assert.equal(preview.read({ ...page, page: 105 }), undefined);
});

test('outline preparation does not extract, initialize or resurrect deleted entries', async () => {
  let reads = 0;
  const storage = { load: async () => null, initialize: () => { reads++; } };
  const model = new OutlineModel(async () => { reads++; }, storage);
  await model.prepareStored();
  assert.equal(model.needsLoad, true);
  storage.load = async () => [];
  await model.prepareStored();
  assert.equal(model.result.status, 'deleted');
  assert.equal(model.needsLoad, false);
  assert.equal(reads, 0);
});

test('opening an outline shares the pending GET and a change discards a late preview', async () => {
  let calls = 0;
  const pending = Promise.withResolvers();
  const model = new OutlineModel(async () => assert.fail(), { load: () => { calls++; return pending.promise; } });
  const prepare = model.prepareStored();
  const open = model.load();
  pending.resolve(entries);
  await Promise.all([prepare, open]);
  assert.equal(calls, 1);
  assert.equal(model.result.entries, entries);
  assert.equal(model.canSave, true);
  model.invalidate();
  const late = model.prepareStored();
  model.invalidate();
  await late;
  assert.equal(model.needsLoad, true);
});
