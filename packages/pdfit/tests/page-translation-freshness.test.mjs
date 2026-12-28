import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { test } from 'node:test';
import { parseTranslationChange } from '../dist/common/protocol/page-translation/index.js';
import { pageOcrModel } from '../dist/front/model/pageOcr.js';
import { runAssistantPagePanel } from '../dist/front/viewer/assistantPageControls.js';
import { pageTranslationModel as model } from '../dist/front/model/page-translation/index.js';
import { createPageTranslationRouter } from '../dist/server/page-translation/router.js';
import { createPageTranslationService } from '../dist/server/page-translation/service.js';
import { PdfPageEditError } from '../dist/server/pdf-page-edit/editPdfPage.js';

const book = { folder: 'TranslationFreshness', filename: 'Fresh.pdf' };
const revision = 'first-pdf-revision';
const defaultLanguages = { source: 'en', target: 'ko' };
const saved = (markdown, text = 'Saved input') => ({
  markdown, languages: defaultLanguages, input: { mode: 'manual', text },
});

test('shared translation save compares the source OCR and saved result before writing', async () => {
  let current = saved('Original saved translation');
  let ocrRevision = 'ocr-one';
  let inOcrLock = false;
  const service = createPageTranslationService({
    get: async () => ({ languages: defaultLanguages, translation: current }),
    save: async (_page, result) => { assert.ok(inOcrLock); current = result; return true; },
  }, {
    getCachedPage: async () => ({ text: 'Page text', revision: ocrRevision, source: 'text-layer' }),
    withPageEdit: async (work) => {
      inOcrLock = true;
      try { return await work(); } finally { inOcrLock = false; }
    },
  }, {});
  const request = { ...book, page: 2, languages: defaultLanguages, input: { mode: 'ocr' } };
  const result = { languages: defaultLanguages, input: request.input, markdown: 'New translation' };
  const { snapshot } = await service.source(request);
  ocrRevision = 'ocr-two';
  assert.equal(await service.save(request, result, snapshot), false);
  const second = await service.source(request);
  current = saved('Manually edited');
  assert.equal(await service.save(request, result, second.snapshot), false);
  assert.equal(current.markdown, 'Manually edited');
  const latest = await service.source(request);
  assert.equal(await service.save(request, result, latest.snapshot), true);
  assert.deepEqual(current, result);
});

async function until(expectation) {
  for (let attempt = 0; attempt < 100 && !expectation(); attempt++) await nextTurn();
  assert.ok(expectation(), 'The translation model did not settle.');
}

test('the translation tab shares the OCR page, follows the viewer and retains manual drafts', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    pageOcrModel.close();
    model.dispose(book.folder, book.filename);
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async url => {
    const endpoint = new URL(url, 'http://pdfit.test');
    if (endpoint.pathname === '/api/page-translation') return Response.json({ languages: defaultLanguages, translation: null });
    return new Response(null, { status: 204 });
  };
  pageOcrModel.open(book.folder, book.filename, 1, 3, revision);
  pageOcrModel.move(1);
  pageOcrModel.selectTab('translation');
  const second = model.target.page;
  assert.equal(second.target.page, 2);
  await until(() => second.loaded);
  second.setMode('manual');
  second.setDraft('Keep this draft');
  pageOcrModel.move(1);
  assert.equal(model.target.page.target.page, 3);
  pageOcrModel.move(1);
  assert.equal(pageOcrModel.target.page, 3);
  pageOcrModel.followViewerPage(book, 2);
  assert.equal(model.target.page, second);
  assert.equal(pageOcrModel.target.page, 2);
  pageOcrModel.selectTab('ocr');
  assert.equal(model.target, null);
  pageOcrModel.followViewerPage(book, 1);
  assert.equal(pageOcrModel.target.page, 2, 'translation does not change the OCR follow setting');
  pageOcrModel.selectTab('translation');
  await until(() => !second.getRefreshing());
  assert.equal(model.target.page.getDraft(), 'Keep this draft');
  assert.equal(model.target.page.mode, 'manual');
  pageOcrModel.updateDocument(book, 'edited', { operation: 'delete', page: 1, pageCount: 2 });
  assert.equal(pageOcrModel.target.page, 1);
  assert.equal(pageOcrModel.target.pageCount, 2);
  assert.equal(model.target.page.target.page, 1);
  await runAssistantPagePanel({ ...book, revision: 'edited' }, 'translation', 'close');
  assert.equal(pageOcrModel.target, null);
  assert.equal(model.target, null);
  assert.equal(pageOcrModel.tab, 'ocr');
});

test('page translation revalidates scoped changes and preserves drafts and streaming output', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    model.dispose(book.folder, book.filename);
    globalThis.fetch = originalFetch;
  });
  const first = Promise.withResolvers();
  const lastLanguageWrite = Promise.withResolvers();
  const pages = new Map([[1, saved('Initial result')], [2, saved('Second result')]]);
  const reads = [];
  const ocr = new Set();
  const ocrReads = [];
  let preferences = defaultLanguages;
  let send;
  let stream;
  let origin;
  globalThis.fetch = async (url, options = {}) => {
    const endpoint = new URL(url, 'http://pdfit.test');
    const method = options.method ?? 'GET';
    if (endpoint.pathname === '/api/ocr/page' && method === 'GET') {
      const pageIndex = Number(endpoint.searchParams.get('pageIndex'));
      ocrReads.push(pageIndex);
      return ocr.has(pageIndex) ? Response.json({ source: 'text-layer', text: 'Available text',
        cached: true, pageIndex, pageCount: 2, durationMs: 0 }) : new Response(null, { status: 204 });
    }
    if (endpoint.pathname === '/api/page-translation/languages') return lastLanguageWrite.promise;
    assert.equal(endpoint.pathname, '/api/page-translation');
    assert.equal(new Headers(options.headers).get('X-Pdfit-Page-Revision'), revision);
    if (method === 'GET') {
      const page = Number(endpoint.searchParams.get('page'));
      reads.push(page);
      if (reads.length === 1) return first.promise;
      return Response.json({ languages: preferences, translation: pages.get(page) ?? null });
    }
    assert.equal(method, 'POST');
    origin = new Headers(options.headers).get('X-Pdfit-Translation-Origin');
    assert.ok(origin);
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        stream = controller;
        send = (event) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      },
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  };

  model.open(book, 1, 2, revision);
  const page = model.target.page;
  const languages = model.target.session.languages;
  model.handleChange({ ...book, kind: 'result', page: 1, revision });
  preferences = { source: 'ja', target: 'ko' };
  pages.set(1, saved('Changed during the first read'));
  first.resolve(Response.json({ languages: defaultLanguages, translation: saved('Obsolete reply') }));
  await until(() => page.output.saved?.markdown === 'Changed during the first read' && !page.loading);
  assert.deepEqual(reads, [1, 1]);
  assert.equal(languages.value.source, 'ja');

  page.setDraft('Keep this unsaved text');
  model.handleChange({ ...book, kind: 'result', page: 2, revision });
  model.handleChange({ ...book, kind: 'result', page: 1, revision: 'obsolete' });
  assert.deepEqual(reads, [1, 1]);
  ocr.add(0);
  model.refreshOcr(book, 1);
  assert.deepEqual(ocrReads, [0]);
  model.refreshOcr(book, 0);
  await until(() => page.ocr === 'ready');

  pages.set(1, saved('Revalidated on focus', 'Changed saved input'));
  model.refresh(book);
  await until(() => page.output.saved?.markdown === 'Revalidated on focus' && !page.loading);
  assert.equal(page.draft, 'Keep this unsaved text');

  model.move(1);
  const anotherPage = model.target.page;
  await until(() => anotherPage.output.saved?.markdown === 'Second result' && !anotherPage.loading);
  pages.set(1, saved('Revalidated on navigation'));
  model.move(-1);
  assert.equal(model.target.page, page);
  assert.equal(page.output.saved?.markdown, 'Revalidated on focus');
  await until(() => page.output.saved?.markdown === 'Revalidated on navigation' && !page.loading);
  assert.equal(page.draft, 'Keep this unsaved text');

  const translation = page.translate(languages.value);
  send({ type: 'progress', phase: 'running' });
  send({ type: 'delta', text: 'Live translation' });
  await until(() => page.output.partial === 'Live translation');
  page.setDraft('More recent draft while translating');
  preferences = { source: 'de', target: 'ko' };
  model.handleChange({ ...book, kind: 'languages' });
  await until(() => languages.value.source === 'de' && !page.loading);
  assert.equal(page.output.partial, 'Live translation');
  assert.equal(page.draft, 'More recent draft while translating');

  const finalized = saved('Finished translation', 'Keep this unsaved text');
  const previousReadCount = reads.length;
  pages.set(1, finalized);
  model.handleChange({ ...book, kind: 'result', page: 1, revision, origin });
  send({ type: 'saved', translation: finalized });
  stream.close();
  await translation;
  assert.equal(reads.length, previousReadCount, 'Skip the originating window’s save notification.');
  assert.equal(page.output.saved?.markdown, 'Finished translation');
  model.close();
  pages.set(1, saved('Revalidated on reopen'));
  model.open(book, 1, 2, revision);
  await until(() => page.output.saved?.markdown === 'Revalidated on reopen' && !page.loading);
  assert.equal(page.draft, 'More recent draft while translating');

  languages.change({ field: 'target', language: 'fr' });
  assert.equal(languages.value.target, 'fr');
  preferences = { source: 'es', target: 'fr' };
  model.handleChange({ ...book, kind: 'languages' });
  lastLanguageWrite.resolve(Response.json({ source: 'de', target: 'fr' }));
  await until(() => languages.value.source === 'es' && !page.loading);
  assert.deepEqual(languages.value, preferences);
});

test('page translation change messages are scoped and scrubbed', () => {
  const origin = '00000000-0000-4000-8000-000000000001';
  assert.deepEqual(parseTranslationChange({ ...book, kind: 'result', page: 2, revision, origin, markdown: 'not part of the message' }),
    { ...book, kind: 'result', page: 2, revision, origin });
  assert.equal(parseTranslationChange({ ...book, kind: 'result', page: 0 }), null);
  assert.equal(parseTranslationChange({ ...book, kind: 'languages', driveFileId: 'remote' }), null);
});


﻿
test('translation router fences revision reads and notifies only persisted changes', async (t) => {
  const changes = [];
  let savedTranslation = null;
  const store = {
    async get() { return { languages: defaultLanguages, translation: savedTranslation }; },
    async setLanguage(_book, { field, language }) { return { ...defaultLanguages, [field]: language }; },
    async save(_page, translation) { savedTranslation = translation; return true; },
  };
  const edits = {
    async ready() {},
    async write(_page, sent, work) {
      if (sent !== revision) throw new PdfPageEditError('conflict');
      return work();
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/page-translation', createPageTranslationRouter(store, { async pdfPageCount() { return 1; } }, {
    resolveModel: async () => ({ baseUrl: 'http://127.0.0.1:1/v1', model: 'fixture', timeoutMs: 2000, ocrConcurrency: 1 }),
    request: async () => new Response(
      'data: {"choices":[{"index":0,"delta":{"content":"Translated"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } }),
    onChange: (change) => changes.push(change),
  }, edits));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}/api/page-translation`;
  const page = { ...book, page: 1 };
  const origin = '00000000-0000-4000-8000-000000000001';
  const headers = { 'Content-Type': 'application/json', 'X-Pdfit-Translation-Origin': origin, 'X-Pdfit-Page-Revision': revision };
  const body = (value) => JSON.stringify(value);
  assert.equal((await fetch(`${base}?${new URLSearchParams(page)}`, { headers })).status, 200);
  assert.equal((await fetch(`${base}?${new URLSearchParams(page)}`, {
    headers: { ...headers, 'X-Pdfit-Page-Revision': 'obsolete' },
  })).status, 409);
  assert.deepEqual(changes, []);
  const language = await fetch(`${base}/languages?${new URLSearchParams(book)}`, {
    method: 'PUT', headers, body: body({ field: 'source', language: 'ja' }),
  });
  assert.equal(language.status, 200);
  assert.deepEqual(await language.json(), { source: 'ja', target: 'ko' });
  const translation = await fetch(base, {
    method: 'POST', headers, body: body({ ...page, languages: defaultLanguages, input: { mode: 'manual', text: 'Source text' } }),
  });
  assert.match(await translation.text(), /"type":"saved"/);
  assert.deepEqual(changes, [
    { ...book, kind: 'languages', origin },
    { ...page, kind: 'result', origin, revision },
  ]);

  const editUrl = base + '?' + new URLSearchParams(page);
  const edit = (markdown, previousMarkdown, requestHeaders = headers) => fetch(editUrl, {
    method: 'PATCH', headers: requestHeaders, body: body({ markdown, previousMarkdown }),
  });
  assert.equal((await edit(' ', 'Translated')).status, 400);
  const staleRevision = await edit('Corrected', 'Translated', { ...headers, 'X-Pdfit-Page-Revision': 'obsolete' });
  assert.equal(staleRevision.status, 409);
  assert.deepEqual(await staleRevision.json(), { code: 'conflict' });
  const outdatedResult = await edit('Corrected', null);
  assert.equal(outdatedResult.status, 409);
  assert.deepEqual(await outdatedResult.json(), { code: 'result_changed' });
  assert.equal(changes.length, 2);
  const updated = await edit('Corrected', 'Translated');
  assert.deepEqual(await updated.json(), {
    languages: defaultLanguages, input: { mode: 'manual', text: 'Source text' }, markdown: 'Corrected',
  });
  assert.deepEqual(changes[2], { ...page, kind: 'result', origin, revision });
  assert.deepEqual(await (await edit('Corrected', 'Translated')).json(), savedTranslation);
  assert.equal(changes.length, 3);
});
