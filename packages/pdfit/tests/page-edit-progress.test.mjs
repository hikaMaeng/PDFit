import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { PDF_PAGE_EDIT_STAGES, PDF_PAGE_EDIT_STREAM } from '../dist/common/protocol/pdf-page-edit/index.js';
import { PageEditModel } from '../dist/front/components/page-edit/model.js';
import { ViewerOpeningModel } from '../dist/front/model/viewerOpening.js';
import { editPdfPage, PdfPageEditError } from '../dist/server/pdf-page-edit/editPdfPage.js';
import { mountPdfPageEdit } from '../dist/server/pdf-page-edit/router.js';

test.beforeEach(t => {
  if (typeof window !== 'undefined') return;
  globalThis.window = new EventTarget();
  t.after(() => { delete globalThis.window; });
});

function stream(...chunks) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  }), { headers: { 'Content-Type': PDF_PAGE_EDIT_STREAM } });
}

async function editor(t, patch) {
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    if (init.method !== 'PATCH') return Response.json({ revision: 'A' });
    assert.equal(init.headers.Accept, PDF_PAGE_EDIT_STREAM);
    return patch();
  });
  const model = new PageEditModel('/book');
  await model.load(new AbortController().signal);
  return model;
}

test('rotation shows progress immediately, blocks a second edit and commits only after the revision', async t => {
  const held = Promise.withResolvers();
  let calls = 0;
  const model = await editor(t, () => { calls++; return held.promise; });
  const stages = [];
  model.subscribe(() => { if (model.saving) stages.push(model.progress.stage); });
  const edit = { operation: 'left', page: 83, pageCount: 120 };
  let saved;
  const saving = model.save(edit, (...args) => { saved = args; });
  assert.equal(model.progress.page, 83);
  assert.equal(model.progress.operation, 'left');
  model.open(1, 120, 'delete');
  await model.save(edit, assert.fail);
  assert.equal(calls, 1);
  assert.equal(model.draft, null);
  assert.equal(saved, undefined);
  held.resolve(stream('{"stage":"read', 'ing"}\n{"stage":"editing"}\n{"stage":"writing"}\n',
    '{"stage":"updating"}\n{"revision":"B"}\n'));
  await saving;
  assert.deepEqual(stages, ['sending', ...PDF_PAGE_EDIT_STAGES]);
  assert.deepEqual(saved, [83, 'B', edit]);
  assert.equal(model.progress, null);
  assert.equal(model.saved, true);
});

test('a streamed error or truncated save clears progress and preserves the draft', async t => {
  const replies = [stream('{"stage":"reading"}\n{"code":"unsupported"}\n'), stream('{"stage":"writing"}\n')];
  const model = await editor(t, () => replies.shift());
  model.open(2, 3, 'delete');
  for (const code of ['unsupported', 'failed']) {
    const saving = model.save(model.draft, assert.fail);
    model.close();
    await saving;
    assert.equal(model.error, code);
    assert.equal(model.draft.page, 2);
    assert.equal(model.saving, false);
    assert.equal(model.saved, false);
    assert.equal(model.getDocumentRevision(), 'A');
  }
});

test('chunk preparation blocks saving without losing the draft, then an edit opens the new revision', async t => {
  const replies = [Response.json({ code: 'chunk-pending' }, { status: 423 }),
    stream('{"code":"chunk-pending"}\n'), stream('{"revision":"B"}\n')];
  const model = await editor(t, () => replies.shift());
  const oldOpening = new ViewerOpeningModel('/book?pageEditRevision=A', model.getDocumentRevision());
  oldOpening.fallback(2);
  model.open(2, 3, 'insert-after');
  for (let attempt = 0; attempt < 2; attempt++) {
    await model.save(model.draft, assert.fail);
    assert.equal(model.error, 'chunk-pending');
    assert.equal(model.getDocumentRevision(), 'A');
    assert.equal(model.draft.page, 2);
  }
  let saved;
  await model.save(model.draft, (...args) => { saved = args; });
  assert.deepEqual(saved, [3, 'B', { operation: 'insert-after', page: 2, pageCount: 4 }]);
  assert.equal(model.getDocumentRevision(), 'B');
  const newOpening = new ViewerOpeningModel('/book?pageEditRevision=B', model.getDocumentRevision());
  assert.equal(model.error, null);
  assert.equal(newOpening.useOriginal, false);
  assert.equal(oldOpening.useOriginal, true);
});

test('publication during entry does not apply a delayed page edit twice or discard an equivalent draft', async t => {
  const initial = Promise.withResolvers();
  const replies = [initial.promise, Response.json({ revision: 'physical2', alias: 'logical2' })];
  const fetch = t.mock.method(globalThis, 'fetch', () => Promise.resolve(replies.shift()));
  const model = new PageEditModel('/book');
  const load = model.load(new AbortController().signal);
  model.accept('original', 'logical', assert.fail);
  initial.resolve(Response.json({ revision: 'physical', alias: 'logical' }));
  await load;
  assert.equal(model.getDocumentRevision(), 'physical');
  assert.equal(model.getDocumentAlias(), 'logical');
  let changes = 0;
  model.accept('logical', 'logical2', () => changes++);
  model.accept('physical', 'logical2', () => changes++);
  model.open(3, 5, 'delete');
  await model.refresh();
  model.accept('logical', 'logical2', () => changes++);
  assert.equal(model.getDocumentRevision(), 'physical2');
  assert.equal(model.draft.page, 3);
  assert.equal(changes, 1);
  assert.equal(fetch.mock.callCount(), 2);
});

test('stale focus refresh and a queued live event cannot repeat a locally saved edit', async t => {
  const pending = Promise.withResolvers();
  const saving = Promise.withResolvers();
  const replies = [Response.json({ revision: 'physical', alias: 'logical' }), pending.promise, saving.promise];
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(replies.shift()));
  const model = new PageEditModel('/book');
  await model.load(new AbortController().signal);
  const refresh = model.refresh();
  let changes = 0;
  const save = model.save({ operation: 'delete', page: 2, pageCount: 4 }, () => changes++);
  model.accept('logical', 'next', () => changes++);
  saving.resolve(Response.json({ revision: 'next' }));
  await save;
  pending.resolve(Response.json({ revision: 'physical', alias: 'logical' }));
  await refresh;
  assert.equal(changes, 1);
  assert.equal(model.getDocumentRevision(), 'next');
  assert.equal(model.error, null);
  assert.equal(model.getDocumentAlias(), undefined);
});

test('insert-after still handles a legacy JSON response', async t => {
  const model = await editor(t, () => Response.json({ revision: 'B' }));
  model.open(2, 3, 'insert-after');
  let saved;
  await model.save(model.draft, (...args) => { saved = args; });
  assert.deepEqual(saved, [3, 'B', { operation: 'insert-after', page: 2, pageCount: 4 }]);
  assert.equal(model.draft, null);
  assert.equal(model.saving, false);
});

test('worker rewrites pages and reports reading, editing and writing in order', async () => {
  const original = await PDFDocument.create();
  original.addPage([180, 240]);
  original.addPage([240, 300]);
  let bytes = await original.save();
  for (const [operation, count, angle] of [['right', 2, 90], ['left', 2, 0], ['insert-before', 3, 0], ['delete', 2, 0]]) {
    const stages = [];
    const revision = await editPdfPage(async () => bytes, { page: 1, operation }, async (result, change) => {
      assert.deepEqual(stages, ['reading', 'editing', 'writing']);
      assert.equal(change.pageCount, count);
      bytes = result;
      return 'B';
    }, stage => stages.push(stage));
    assert.equal(revision, 'B');
    const edited = await PDFDocument.load(bytes);
    assert.equal(edited.getPageCount(), count);
    assert.equal(edited.getPage(0).getRotation().angle, angle);
  }
});

test('read failures, simultaneous edits and invalid documents never publish stale worker output', async () => {
  const held = Promise.withResolvers();
  const input = { page: 1, operation: 'right' };
  const first = editPdfPage(() => held.promise, input, assert.fail);
  await assert.rejects(editPdfPage(assert.fail, input, assert.fail), { code: 'busy' });
  held.reject(new PdfPageEditError('conflict'));
  await assert.rejects(first, { code: 'conflict' });
  await assert.rejects(editPdfPage(async () => new Uint8Array(4), input, assert.fail), { code: 'invalid' });
  const fresh = await PDFDocument.create();
  fresh.addPage([100, 100]);
  assert.equal(await editPdfPage(() => fresh.save(), input, async (_, change) => {
    assert.equal(change.pageCount, 1);
    return 'fresh';
  }), 'fresh');
});

test('conflicts after the first progress line use a terminal code, legacy callers keep HTTP 409', async () => {
  let handle;
  const router = { get() {}, patch(_path, _upload, handler) { handle = handler; } };
  mountPdfPageEdit(router, '/test', () => ({
    async save(_revision, _input, report) {
      report?.('reading');
      throw new PdfPageEditError('conflict');
    },
  }), assert.fail);
  for (const accept of ['*/*', PDF_PAGE_EDIT_STREAM]) {
    const output = [];
    const res = {
      set(headers) { assert.equal(headers['X-Accel-Buffering'], 'no'); },
      write(line) { this.headersSent = true; output.push(JSON.parse(line)); },
      end(line) { output.push(JSON.parse(line)); },
      status(code) { output.push(code); return this; },
      json(body) { output.push(body); },
    };
    await handle({ body: { revision: 'A', operation: 'delete', page: '2' }, get: () => accept }, res);
    assert.deepEqual(output, [accept === '*/*' ? 409 : { stage: 'reading' }, { code: 'conflict' }]);
  }
});
