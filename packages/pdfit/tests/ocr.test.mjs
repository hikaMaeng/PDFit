import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { setImmediate as settle, setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { PDFDocument, TextRenderingMode, setTextRenderingMode } from 'pdf-lib';
import sharp from 'sharp';
import { buildPdf } from './fixtures/pdfFixture.mjs';
import pageTextTask, { joinTextItems, meaningfulLength } from '../dist/server/ocr/pdfPageTextTask.worker.js';
import { createOcrScan } from '../dist/server/ocr/ocrScan.js';
import { createOcrService, pageOcrCacheName } from '../dist/server/ocr/ocrService.js';
import { readLayout } from '../dist/server/ocr/layout.js';
import { cleanOcrOutput, recognizeImageText } from '../dist/server/ocr/visionOcr.js';
import { createOcrRouter } from '../dist/server/routes/ocr.js';
import { createEventsRouter } from '../dist/server/routes/events.js';
import { parseClipOcrChange, parsePageOcrChange } from '../dist/common/protocol/ocr/change.js';
import { PDF_PAGE_REVISION_HEADER } from '../dist/common/protocol/pdf-page-edit/index.js';
import { handlePageOcrChange, pageOcrModel, refreshPageOcr } from '../dist/front/model/pageOcr.js';
import { pageSpeechModel } from '../dist/front/model/pageSpeech.js';
import { getOcrScanModel } from '../dist/front/model/ocrScanModel.js';
import { createBookmarksRouter } from '../dist/server/api/bookmarks/index.js';
import { AiModelRequestError } from '../dist/server/services/aiModelRequest.js';
import { createLibraryVolumeGuard, LibraryOfflineError, LIBRARY_VOLUME_COOLDOWN_MS } from '../dist/server/services/libraryVolume.js';

const AI_URL = 'http://ai.test/v1/chat/completions';
const visionServer = { baseUrl: 'http://ai.test/v1', model: 'vision-model', timeoutMs: 5_000 };

function visionFetch({ answer = '스캔된 글자', status = 200 } = {}) {
  const calls = [];
  const request = async (input, init) => {
    assert.equal(String(input), AI_URL);
    const body = JSON.parse(init.body);
    calls.push(body);
    if (status !== 200) return new Response('{}', { status });
    return new Response(JSON.stringify({ choices: [{ message: { content: answer }, finish_reason: 'stop' }] }), { status: 200 });
  };
  return { request, calls };
}

/** Runs submitted tasks with the real worker script on this thread and settles them. */
function inlineScheduler(getService) {
  const submitted = [];
  const submit = (task) => {
    submitted.push(task);
    queueMicrotask(async () => {
      const started = Date.now();
      let outcome;
      try { outcome = { ok: true, result: await pageTextTask.run(task.payload, { id: 'x', type: 'page-text', key: task.key }), durationMs: Date.now() - started }; } catch (error) { outcome = { ok: false, error: { code: 'script-error', name: 'Error', message: error.message }, durationMs: 0 }; }
      getService().definition.onSettled({ key: task.key, payload: task.payload }, outcome);
    });
    return 'queued';
  };
  return { submit, submitted };
}

async function fixture() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-ocr-'));
  const textPdf = path.join(base, 'text.pdf');
  const blankPdf = path.join(base, 'blank.pdf');
  await fs.writeFile(textPdf, buildPdf({ label: 'PDFit OCR' }));
  await fs.writeFile(blankPdf, buildPdf({ label: '' }));
  return { base, textPdf, blankPdf };
}

test('Robo only reads cached review pages and cancels current-page vision when the reader leaves', { timeout: 10000 }, async t => {
  const { base, textPdf } = await fixture();
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const pdf = await PDFDocument.create();
  pdf.addPage().drawRectangle({ x: 20, y: 20, width: 80, height: 80 });
  await fs.writeFile(textPdf, await pdf.save());
  const started = Promise.withResolvers();
  const controller = new AbortController();
  const scheduler = inlineScheduler(() => service);
  const service = createOcrService({
    resolveSourcePath: async () => textPdf,
    sourceStamps: async () => ({ cacheStamp: '1-1', stamp: '1-1' }),
    submit: scheduler.submit, cacheRoot: path.join(base, 'ocr'),
    resolveVisionServer: async () => visionServer,
    request: async (_, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      started.resolve(signal);
    }),
  });
  assert.equal(await service.readReferencePage('A', 'text.pdf', 0, controller.signal, true), null);
  assert.equal(scheduler.submitted.length, 0);
  const pending = service.readReferencePage('A', 'text.pdf', 0, controller.signal);
  const signal = await started.promise;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(signal.aborted, true);
});

const testRevision = (label) => createHash('sha256').update(label).digest('hex');

for (const model of ['missing', 'failed', 'ready']) {
  test(`registration scan uses PDF text around an image, model ${model}`, { timeout: 15000 }, async (t) => {
    const { base, textPdf } = await fixture();
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('First layer');
    pdf.addPage().drawRectangle({ x: 20, y: 20, width: 80, height: 80 });
    pdf.addPage().drawText('Last layer');
    pdf.addPage();
    await fs.writeFile(textPdf, await pdf.save());
    const mock = visionFetch({ status: model === 'failed' ? 503 : 200, answer: 'Image text' });
    const indexed = new Map();
    const claims = [];
    const done = Promise.withResolvers();
    const book = { id: '1', folder: 'A', filename: 'text.pdf', stamp: '1-1', nextPage: 1 };
    let pending = true;
    let service;
    const scheduler = inlineScheduler(() => service);
    service = createOcrService({
      resolveSourcePath: async () => textPdf,
      sourceStamps: async () => ({ cacheStamp: '1-1', stamp: '1-1' }),
      submit: scheduler.submit, cacheRoot: path.join(base, 'ocr'),
      resolveVisionServer: async () => model === 'missing' ? null : visionServer, request: mock.request,
      registrationScans: {
        next: async () => pending ? book : undefined,
        claim: async (_, page) => { claims.push(page); return true; },
        finish: async () => { pending = false; done.resolve(); },
      },
      pageSearchIndex: {
        listBooks: async () => [],
        save: async (_folder, _filename, _stamp, page, text) => indexed.set(page, text),
        listPages: async (_folder, _filename, _stamp, page) => indexed.has(page) ? [page] : [],
      },
    });
    service.registrations.wake();
    service.registrations.wake();
    await done.promise;
    assert.deepEqual(claims, [1, 2, 3, 4]);
    assert.deepEqual(scheduler.submitted.map(task => task.payload.pageIndex), [null, 0, 1, 2, 3]);
    assert.equal(mock.calls.length, model === 'missing' ? 0 : 1);
    assert.equal(indexed.get(0), 'First layer');
    assert.equal(indexed.get(1), model === 'ready' ? 'Image text' : undefined);
    assert.equal(indexed.get(2), 'Last layer');
    assert.equal((await service.getCachedPage('A', 'text.pdf', 2)).source, 'text-layer');
    assert.equal((await service.getCachedPage('A', 'text.pdf', 3)).source, 'blank');
    assert.equal(service.scan.get('A', 'text.pdf').status, 'completed');
  });
}

test('registration resumes at the next page, skips indexed pages and stops on source changes', async () => {
  const calls = [];
  const scan = createOcrScan({
    resolveDocument: async () => ({ stamp: '1-1' }),
    prepare: async () => 6, concurrency: async () => 4, log() {},
    assertCurrent: async () => {},
    listIndexedPages: async (_, index) => index === 2 ? [2] : [],
    recognizePage: async (_, index) => { calls.push(index); if (index === 3) throw new Error('page failed'); },
  });
  const claims = [];
  const claim = async page => { claims.push(page); return true; };
  await scan.runRegistration('A', 'a.pdf', 3, { stamp: '1-1', claim });
  assert.deepEqual(claims, [3, 4, 5, 6]);
  assert.deepEqual(calls, [3, 4, 5]);
  await scan.runRegistration('A', 'b.pdf', 1, { stamp: '2-2', claim });
  assert.equal(scan.get('A', 'b.pdf').failure, 'source-changed');
  assert.deepEqual(claims, [3, 4, 5, 6]);
});

test('open page OCR follows scoped changes without overwriting a draft or a newer page', async (t) => {
  const book = { folder: 'Popup', filename: 'book.pdf' };
  const request = [];
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url.endsWith('/speech/script/status')) return Promise.resolve(Response.json({ sentences: null, scriptRevision: null }));
    const response = Promise.withResolvers();
    request.push({ url, options, reply: response.resolve });
    return response.promise;
  });
  t.after(pageOcrModel.close);
  const notify = (revision, pageIndex = 0, scope = book) =>
    handlePageOcrChange({ ...scope, pageIndex, revision: testRevision(revision), scan: true });
  const result = (text, revision, pageIndex = 0) => Response.json({ text, revision: testRevision(revision), pageIndex, source: 'text-layer', cached: true, durationMs: 1, pageCount: 3 });

  pageOcrModel.open(book.folder, book.filename, 1, 3, 'pdf-revision');
  pageOcrModel.open(book.folder, book.filename, 1, 3, 'pdf-revision');
  notify('unrelated-page', 1);
  notify('unrelated-book', 0, { ...book, folder: 'Other' });
  assert.equal(request.length, 1);
  assert.equal(request[0].url, '/api/ocr/page?folder=Popup&filename=book.pdf&pageIndex=0');
  assert.equal(request[0].options.method ?? 'GET', 'GET');
  assert.equal(request[0].options.headers[PDF_PAGE_REVISION_HEADER], 'pdf-revision');
  notify('scanned');
  request[0].reply(new Response(null, { status: 204 }));
  await settle();
  assert.equal(request.length, 2, 'a completion observed during lookup triggers a trailing lookup');
  assert.match(request[1].url, /^\/api\/ocr\/page\?/);
  request[1].reply(result('New scan', 'scanned'));
  await settle();
  assert.equal(pageOcrModel.state.result.text, 'New scan');

  const version = pageOcrModel.getVersion();
  notify('scanned');
  assert.equal(request.length, 2, 'an already-displayed revision needs no lookup');
  refreshPageOcr(book);
  request[2].reply(result('New scan', 'scanned'));
  await settle();
  assert.equal(pageOcrModel.getVersion(), version, 'unmodified content does not rerender the popup');

  pageOcrModel.edit();
  pageOcrModel.changeDraft('Unsaved draft');
  notify('edited');
  assert.equal(request.length, 3);
  assert.equal(pageOcrModel.state.draft, 'Unsaved draft');
  pageOcrModel.cancelEdit();
  request[3].reply(result('Saved elsewhere', 'edited'));
  await settle();
  assert.equal(pageOcrModel.state.result.text, 'Saved elsewhere');

  pageOcrModel.open(book.folder, book.filename, 1, 3, 'pdf-revision');
  pageOcrModel.move(1);
  assert.equal(request[4].options.signal.aborted, true);
  assert.equal(new URL(request[5].url, 'http://localhost').searchParams.get('pageIndex'), '1');
  request[5].reply(result('Page two', 'second-page', 1));
  request[4].reply(result('Old page one', 'late'));
  await settle();
  assert.equal(pageOcrModel.state.result.text, 'Page two');
});

test('auto-follow coalesces viewer moves, keeps a draft and only reads the latest page', async (t) => {
  const book = { folder: 'Popup', filename: 'follow.pdf' };
  const requests = [];
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url.endsWith('/speech/script/status')) return Promise.resolve(Response.json({ sentences: null, scriptRevision: null }));
    const response = Promise.withResolvers();
    requests.push({ url, options, reply: response.resolve });
    return response.promise;
  });
  t.after(pageOcrModel.close);
  const replyPage = (request, pageIndex) => request.reply(Response.json({
    text: `Page ${pageIndex + 1}`, revision: testRevision(String(pageIndex)), pageIndex, source: 'text-layer', cached: true, durationMs: 1, pageCount: 4,
  }));
  const body = (request) => JSON.parse(request.options.body);

  pageOcrModel.open(book.folder, book.filename, 1, 4);
  replyPage(requests.shift(), 0);
  await settle();
  pageOcrModel.followViewerPage(book, 2);
  assert.equal(pageOcrModel.target.page, 1);
  pageOcrModel.toggleAutoFollow(2);
  assert.equal(pageOcrModel.target.page, 2);
  replyPage(requests.shift(), 1);
  await settle();

  pageOcrModel.edit();
  pageOcrModel.changeDraft('Unsaved draft');
  pageOcrModel.followViewerPage(book, 4);
  pageOcrModel.followViewerPage(book, 1);
  assert.equal(pageOcrModel.target.page, 2);
  assert.equal(pageOcrModel.state.draft, 'Unsaved draft');
  assert.equal(requests.length, 0);
  pageOcrModel.cancelEdit();
  assert.equal(pageOcrModel.target.page, 1);
  replyPage(requests.shift(), 0);
  await settle();

  pageOcrModel.selectTab('speech');
  replyPage(requests.shift(), 0);
  await settle();
  pageOcrModel.readAloud();
  const firstSpeech = requests.shift();
  assert.equal(body(firstSpeech).pageIndex, 0);
  pageOcrModel.followViewerPage(book, 2);
  assert.equal(firstSpeech.options.signal.aborted, true);
  assert.equal(pageSpeechModel.state.status, 'idle');
  const skippedLookup = requests.shift();
  pageOcrModel.followViewerPage(book, 3);
  assert.equal(skippedLookup.options.signal.aborted, true);
  replyPage(skippedLookup, 1);
  requests.shift().reply(new Response(null, { status: 204 }));
  await settle();
  const scan = requests.shift();
  assert.equal(body(scan).pageIndex, 2);
  replyPage(scan, 2);
  await settle();
  const latestSpeech = requests.shift();
  assert.equal(body(latestSpeech).pageIndex, 2);
  assert.equal(body(latestSpeech).revision, testRevision('2'));
  assert.equal(pageOcrModel.state.result.text, 'Page 3');

  pageOcrModel.followViewerPage(book, 4);
  assert.equal(latestSpeech.options.signal.aborted, true);
  pageOcrModel.stopContinuingSpeech();
  requests.shift().reply(new Response(null, { status: 204 }));
  await settle();
  requests.shift().reply(new Response(null, { status: 204 }));
  await settle();
  requests.shift().reply(Response.json({ configured: true }));
  await settle();
  assert.equal(pageOcrModel.state.status, 'unscanned');
  assert.equal(requests.length, 0);
  pageOcrModel.toggleAutoFollow(4);
  pageOcrModel.followViewerPage(book, 1);
  assert.equal(pageOcrModel.target.page, 4);
});

test('scan status refreshes again after a terminal job arrives during a page-list request', async (t) => {
  const requests = { job: [], pages: [] };
  t.mock.method(globalThis, 'fetch', (url) => {
    const response = Promise.withResolvers();
    requests[url.startsWith('/api/ocr/scan/pages') ? 'pages' : 'job'].push(response.resolve);
    return response.promise;
  });
  const model = getOcrScanModel('Popup', 'scan.pdf', 'initial');
  const unsubscribe = model.subscribe(() => undefined);
  t.after(unsubscribe);
  const job = { id: 'scan', status: 'failed', startPage: 1, pageCount: 2, activePages: [], processedPages: 1, failedPage: 2 };
  requests.job[0](Response.json({ job }));
  await settle();
  requests.pages[0](Response.json({ pages: [] }));
  await settle();
  assert.equal(requests.pages.length, 2);
  assert.equal(model.firstUnscannedPage(2), null, 'ignore the result from before the job ended');
  requests.pages[1](Response.json({ pages: [0] }));
  await settle();
  assert.deepEqual([...model.pages], [[0, 'saved']]);
  assert.equal(model.firstUnscannedPage(2), 2);

  const refresh = model.refresh();
  requests.job[1](Response.json({ job: { ...job, failure: 'source-changed' } }));
  await refresh;
  assert.equal(model.job.failure, 'source-changed');
  assert.equal(requests.pages.length, 2, 'job diagnostics do not request the same page list');

  const version = model.getVersion();
  const refreshPages = model.refreshPages();
  requests.pages[2](Response.json({ pages: [], blankPages: [0] }));
  await refreshPages;
  assert.deepEqual([...model.pages], [[0, 'blank']]);
  assert.ok(model.getVersion() > version, 'text-to-blank changes must update the grid even at the same page count');
});

test('server events carry scoped page OCR freshness without exposing page text', async (t) => {
  const bus = new EventEmitter();
  const app = express();
  app.use('/api/events', createEventsRouter(bus));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/events`);
  const reader = response.body.getReader();
  try {
    const change = { folder: 'Shelf', filename: 'Book.pdf', pageIndex: 3, revision: 'new-ocr', scan: true };
    bus.emit('page-ocr.changed', change);
    const { value } = await reader.read();
    const [event, data] = new TextDecoder().decode(value).trimEnd().split('\n');
    assert.equal(event, 'event: page-ocr.changed');
    assert.deepEqual(parsePageOcrChange(data.slice('data: '.length)), change);
    assert.equal(parsePageOcrChange('{"pageIndex":-1}'), null);
    const clip = { folder: 'Shelf', filename: 'Book.pdf', id: 'clip' };
    bus.emit('clip-ocr.changed', clip);
    const { value: clipValue } = await reader.read();
    const [clipEvent, clipData] = new TextDecoder().decode(clipValue).trimEnd().split('\n');
    assert.equal(clipEvent, 'event: clip-ocr.changed');
    assert.deepEqual(parseClipOcrChange(clipData.slice('data: '.length)), clip);
  } finally {
    await reader.cancel();
  }
});

test('text items are joined into lines; per-glyph items stay together', () => {
  const at = (str, x, baseline, width, hasEOL = false) => ({ str, x, baseline, top: baseline - 10, width, height: 10, hasEOL });
  assert.equal(joinTextItems([at('클', 0, 20, 10), at('린', 10, 20, 10), at('코드', 25, 20, 20), at('둘째 줄', 0, 40, 40)]), '클린 코드\n둘째 줄');
  assert.equal(joinTextItems([at('end', 0, 20, 20, true), at('next', 30, 20, 20)]), 'end\nnext');
  assert.equal(meaningfulLength(' \n\t '), 0);
  assert.equal(cleanOcrOutput('```text\nHello\r\nWorld\n```'), 'Hello\nWorld');
});

test('the Bot PDF inspection distinguishes a raster scan, an OCR overlay, and visible text', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-inspection-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const sourcePath = path.join(base, 'mixed.pdf');
  const pdf = await PDFDocument.create();
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#111111' } }).png().toBuffer();
  const image = await pdf.embedPng(png);
  pdf.addPage([240, 320]).drawImage(image, { width: 240, height: 320 });
  const ocr = pdf.addPage([240, 320]);
  ocr.drawImage(image, { width: 240, height: 320 });
  ocr.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
  ocr.drawText('Hidden OCR layer');
  pdf.addPage([240, 320]).drawText('Visible text layer');
  await fs.writeFile(sourcePath, await pdf.save());
  assert.deepEqual(await pageTextTask.run({ sourcePath, pageIndex: null, inspectDocument: true }), {
    pageCount: 3, firstPage: { widthPoints: 240, heightPoints: 320 }, sampledPages: [
      { page: 1, content: 'image-without-text' }, { page: 2, content: 'hidden-text-and-image' }, { page: 3, content: 'visible-text' },
    ],
  });
});

test('the worker reads the text layer, inside a rectangle, and renders only an area without text', async () => {
  const { base, textPdf, blankPdf } = await fixture();
  try {
    const page = await pageTextTask.run({ sourcePath: textPdf, pageIndex: 0 });
    assert.equal(page.text, 'PDFit OCR');
    assert.equal(page.pageCount, 1);
    assert.equal(page.pageWidth, 300);
    assert.equal(page.image, undefined);

    // The line sits at x=20, baseline y=200 in top-left points.
    const inside = await pageTextTask.run({ sourcePath: textPdf, pageIndex: 0, rect: { x: 0, y: 160, width: 300, height: 60 }, render: { width: 400, quality: 80 } });
    assert.equal(inside.text, 'PDFit OCR');
    assert.equal(inside.image, undefined, 'text was found, so nothing is rendered');

    const band = await pageTextTask.run({ sourcePath: textPdf, pageIndex: 0, rect: { x: 0, y: 0, width: 300, height: 100 }, render: { width: 400, quality: 80 } });
    assert.equal(band.text, '');
    assert.equal(band.matchedItems, 0);
    const jpeg = Buffer.from(band.image.jpegBase64, 'base64');
    assert.deepEqual([...jpeg.subarray(0, 3)], [0xff, 0xd8, 0xff]);
    assert.equal(band.image.width, 400);
    assert.equal(band.image.height, Math.ceil(100 * (400 / 300)));

    const blank = await pageTextTask.run({ sourcePath: blankPdf, pageIndex: 0, render: { width: 300, quality: 80 } });
    assert.equal(meaningfulLength(blank.text), 0);
    assert.ok(blank.image);

    await assert.rejects(pageTextTask.run({ sourcePath: textPdf, pageIndex: 3 }), /outside 1\.\.1/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('layout OCR stores the searchable text and an editable script together', async t => {
  const { base, blankPdf } = await fixture();
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const blocks = [
    ['text', '출처https：//example.org/123'], ['text', 'T95m5ョA9lli9n트B'], ['text', '| 시노그램 개념도'],
    ['text', 'CHAPTER 6.'], ['text', 'width=755'], ['text', '주파수 분포]'],
    ['text', 'apmapdamard Produe\n로 그림을 구합니다.'], ['text', '미분방정식Hloattoeion\n의 해를 찾습니다.'],
    ['header', '책 제목'], ['caption', '다음 그림'], ['title', '실험'],
    ['text', '• PQFT [Guo et. al., CVPR 2008]:\n- Compute frame difference.'],
    ['text', '위 그림에서 진폭차를 구합니다. Phase1과 Amp2를 사용합니다.'],
    ['text', '#중간결과\nplt.figure(figsize=(15, 15))'], ['code', 'print(1)'],
    ['text', '| 램프 필터링한 시노그램 |'], ['text', 'MRI에서 나오는 자기장에 달라붙었을까요？'],
    ['list', '●미분방정식differential equation을 바꿉니다.\n◦DCT와 DST를 씁니다.'],
  ].map(([kind, text]) => ({ kind, text, bbox: [20, 30, 980, 90] }));
  const text = blocks.map(b => b.text).join('\n');
  const network = visionFetch({ answer: JSON.stringify({ format: 'pdfit-ocr-layout-v1', text, blocks }) });
  const scheduler = inlineScheduler(() => service);
  const service = createOcrService({
    resolveSourcePath: async () => blankPdf, sourceStamps: async () => ({ cacheStamp: 'a', stamp: 'a' }),
    submit: scheduler.submit, resolveVisionServer: async () => ({ ...visionServer, model: 'pdfit-ocr-layout' }),
    cacheRoot: path.join(base, 'ocr'), request: network.request,
  });
  const page = ['A', 'book.pdf', 0];
  const result = await service.recognizePage(...page);
  assert.equal(result.text, text);
  assert.equal(network.calls.length, 1);
  assert.equal(network.calls[0].messages[0].content[0].text, 'pdfit-ocr-layout-v1');
  const script = await service.getPageSpeechScript(...page, result.revision);
  assert.deepEqual(script.sentences, ['미분방정식 의 해를 찾습니다.', '위 그림에서 진폭차를 구합니다.', 'Phase1과 Amp2를 사용합니다.',
    'MRI에서 나오는 자기장에 달라붙었을까요?', '미분방정식을 바꿉니다.', 'DCT와 DST를 씁니다.']);
  await service.savePageSpeechScript(...page, result.revision, script.scriptRevision, ['수정한 대본입니다.']);
  const rescan = await service.recognizePage(...page, undefined, undefined, true);
  assert.deepEqual((await service.getPageSpeechScript(...page, rescan.revision)).sentences, ['수정한 대본입니다.']);
  const edited = await service.savePageText(...page, rescan.revision, '새로 쓴 원문입니다.');
  assert.equal((await service.getPageSpeechScript(...page, edited.revision)).sentences, null);
});

test('layout OCR rejects broken responses and distinguishes a silent page from missing OCR', async () => {
  const server = { ...visionServer, model: 'pdfit-ocr-layout' };
  const read = answer => recognizeImageText(server, { bytes: Buffer.from('x'), type: 'image/jpeg' }, visionFetch({ answer }).request);
  const layout = { format: 'pdfit-ocr-layout-v1', text: '코드만', blocks: [{ kind: 'code', text: '코드만', bbox: [0, 0, 1, 1] }] };
  assert.deepEqual(readLayout(JSON.stringify(layout)), { text: '코드만', sentences: [] });
  assert.equal(await read(JSON.stringify(layout)), '코드만');
  await assert.rejects(read('bad json'), /Invalid structured OCR/);
  await assert.rejects(read(JSON.stringify({ ...layout, blocks: [] })), /Invalid structured OCR/);
  layout.blocks[0].bbox = [100, 1, 0, 0];
  await assert.rejects(read(JSON.stringify(layout)), /Invalid structured OCR/);
});

test('opening page OCR imports the text layer and leaves pages without text for manual scanning', async () => {
  const { base, textPdf, blankPdf } = await fixture();
  try {
    const files = { 'A\u0000text.pdf': textPdf, 'A\u0000blank.pdf': blankPdf };
    const network = visionFetch({ answer: '```\n스캔된 글자\n```' });
    let vision = visionServer;
    let sourceStamp = '1-1';
    const indexed = [];
    const changes = [];
    let service;
    const scheduler = inlineScheduler(() => service);
    service = createOcrService({
      resolveSourcePath: async (folder, filename) => files[`${folder}\u0000${filename}`] ?? null,
      sourceStamps: async () => ({ cacheStamp: '1-1', stamp: sourceStamp }),
      submit: scheduler.submit,
      resolveVisionServer: async () => vision,
      cacheRoot: path.join(base, 'ocr'),
      request: network.request,
      onPageChanged: (change) => changes.push(change),
      pageSearchIndex: { save: async (...entry) => { indexed.push(entry); } },
    });

    assert.equal(await service.getCachedPage('A', 'text.pdf', 0), null);
    assert.equal(await service.getCachedPage('A', 'blank.pdf', 0), null);
    assert.equal(scheduler.submitted.length, 0);
    assert.equal(network.calls.length, 0);
    assert.equal(indexed.length, 0);
    const imported = await Promise.all([
      service.loadPageTextLayer('A', 'text.pdf', 0),
      service.loadPageTextLayer('A', 'text.pdf', 0),
    ]);
    const [first, concurrent] = imported.sort((a, b) => Number(a.cached) - Number(b.cached));
    assert.deepEqual({ text: first.text, source: first.source, cached: first.cached, pageCount: first.pageCount }, { text: 'PDFit OCR', source: 'text-layer', cached: false, pageCount: 1 });
    assert.equal(concurrent.revision, first.revision);
    assert.equal(concurrent.cached, true);
    assert.equal(scheduler.submitted[0].payload.render, undefined);
    assert.equal(network.calls.length, 0, 'a page with text never reaches the vision model');
    const expectedCached = { text: 'PDFit OCR', source: 'text-layer', cached: true, pageCount: 1, pageIndex: 0 };
    const { durationMs, revision, ...cached } = await service.getCachedPage('A', 'text.pdf', 0);
    assert.deepEqual(cached, expectedCached);
    assert.match(revision, /^[a-f0-9]{64}$/);
    assert.equal(revision, first.revision);
    assert.equal(indexed.length, 1, 'concurrent imports index the page once');
    assert.deepEqual(changes, [{ folder: 'A', filename: 'text.pdf', pageIndex: 0, revision, scan: false }]);
    sourceStamp = '2-1';
    assert.equal(await service.getCachedPage('A', 'text.pdf', 0), null, 'an older metadata stamp is a cache miss even with the same cache filename');
    sourceStamp = '1-1';
    const second = await service.recognizePage('A', 'text.pdf', 0);
    assert.equal(second.cached, true);
    assert.equal(changes.length, 1, 'cache reads do not notify other readers');
    assert.equal(scheduler.submitted.length, 1, 'the cached result needs no task');
    await fs.stat(path.join(base, 'ocr', pageOcrCacheName('A', 'text.pdf', 'v2-1-1', 0)));

    const edited = await service.savePageText('A', 'text.pdf', 0, revision, '# Edited\n\n**Markdown**');
    assert.equal(edited.edited, true);
    assert.notEqual(edited.revision, revision);
    assert.equal(changes.at(-1).revision, edited.revision);
    assert.equal((await service.loadPageTextLayer('A', 'text.pdf', 0)).revision, edited.revision);
    assert.equal((await service.recognizePage('A', 'text.pdf', 0)).text, edited.text);
    assert.equal((await service.recognizePage('A', 'text.pdf', 0, undefined, undefined, 'empty')).text, edited.text);
    assert.deepEqual(indexed.at(-1), ['A', 'text.pdf', sourceStamp, 0, edited.text]);
    assert.equal((await service.savePageText('A', 'text.pdf', 0, revision, edited.text)).revision, edited.revision);
    await assert.rejects(service.savePageText('A', 'text.pdf', 0, revision, 'stale edit'), { status: 409 });
    const empty = await service.savePageText('A', 'text.pdf', 0, edited.revision, '');
    assert.equal((await service.getCachedPage('A', 'text.pdf', 0)).revision, empty.revision);
    assert.equal((await service.recognizePage('A', 'text.pdf', 0)).text, '');
    assert.deepEqual(indexed.at(-1), ['A', 'text.pdf', sourceStamp, 0, '']);
    const refreshed = await service.recognizePage('A', 'text.pdf', 0, undefined, undefined, 'empty');
    assert.equal(refreshed.text, first.text);
    assert.equal((await service.getCachedPage('A', 'text.pdf', 0)).text, first.text);

    assert.equal(await service.loadPageTextLayer('A', 'blank.pdf', 0), null);
    assert.equal(scheduler.submitted.at(-1).payload.render, undefined);
    assert.equal(network.calls.length, 0);
    assert.equal(await service.getCachedPage('A', 'blank.pdf', 0), null);
    const scanned = await service.recognizePage('A', 'blank.pdf', 0);
    assert.equal(scanned.source, 'vision');
    assert.equal(scanned.text, '스캔된 글자', 'a wrapping code fence is removed');
    assert.equal(network.calls.length, 1);
    const content = network.calls[0].messages[0].content;
    assert.equal(content[1].type, 'image_url');
    assert.match(content[1].image_url.url, /^data:image\/jpeg;base64,\/9j\//, 'the rendered page is sent as JPEG');
    assert.equal(network.calls[0].model, 'vision-model');
    assert.equal((await service.getCachedPage('A', 'blank.pdf', 0)).text, scanned.text);

    vision = null;
    await fs.rm(path.join(base, 'ocr'), { recursive: true, force: true });
    const none = await service.recognizePage('A', 'blank.pdf', 0);
    assert.equal(none.source, 'none');
    assert.equal(none.text, '');
    assert.equal(await service.getCachedPage('A', 'blank.pdf', 0), null);
    await assert.rejects(fs.stat(path.join(base, 'ocr', pageOcrCacheName('A', 'blank.pdf', 'v2-1-1', 0))), 'an unreadable page is not cached');

    await assert.rejects(service.recognizePage('A', 'missing.pdf', 0), /File not found/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('indexed page OCR stays readable and editable after losing the file cache', async () => {
  const { base, textPdf } = await fixture();
  try {
    await fs.writeFile(textPdf, buildPdf({ labels: ['Saved', 'Edited blank', 'Unscanned'] }));
    let stamp = '1-1';
    const saved = new Map([['1-1:0', '  # Saved OCR\n\nOriginal Markdown  '], ['1-1:1', '']]);
    const writes = [];
    const service = createOcrService({
      resolveSourcePath: async () => textPdf,
      sourceStamps: async () => ({ cacheStamp: stamp, stamp }),
      submit: () => assert.fail('A saved-text lookup or edit must not submit a PDF task'),
      resolveVisionServer: async () => assert.fail('A saved-text lookup or edit must not resolve a model'),
      cacheRoot: path.join(base, 'ocr'),
      pageSearchIndex: {
        readPage: async (_folder, _filename, source, page) => saved.get(`${source}:${page}`) ?? null,
        save: async (_folder, _filename, source, page, text) => { writes.push(text); saved.set(`${source}:${page}`, text); },
      },
    });

    const result = await service.getCachedPage('A', 'text.pdf', 0);
    assert.equal(result.text, saved.get('1-1:0'));
    assert.equal(result.source, 'ocr-search-index');
    assert.equal(result.pageCount, null);
    assert.equal(result.cached, true);
    assert.match(result.revision, /^[a-f0-9]{64}$/);
    assert.equal((await service.getCachedPage('A', 'text.pdf', 1)).text, '');
    assert.equal(await service.getCachedPage('A', 'text.pdf', 2), null);
    assert.deepEqual(writes, []);
    await assert.rejects(fs.stat(path.join(base, 'ocr')), { code: 'ENOENT' });

    const speech = ['Saved OCR.', 'Original Markdown.'];
    const generated = await service.savePageSpeechScript('A', 'text.pdf', 0, result.revision, null, speech);
    assert.deepEqual(generated.sentences, speech);
    assert.deepEqual(await service.getPageSpeechScript('A', 'text.pdf', 0, result.revision), generated);
    const deleted = await service.savePageSpeechScript('A', 'text.pdf', 0, result.revision, generated.scriptRevision, null);
    assert.equal(deleted.sentences, null);
    assert.equal(await service.savePageSpeechScript('A', 'text.pdf', 0, result.revision, null, speech), null);
    assert.deepEqual(await service.getPageSpeechScript('A', 'text.pdf', 0, result.revision), deleted);
    const regenerated = await service.savePageSpeechScript('A', 'text.pdf', 0, result.revision, deleted.scriptRevision, speech);
    assert.deepEqual(regenerated.sentences, speech);
    assert.equal((await service.getCachedPage('A', 'text.pdf', 0)).text, result.text);

    const edited = await service.savePageText('A', 'text.pdf', 0, result.revision, '# Fixed');
    assert.equal(edited.edited, true);
    assert.deepEqual(writes, ['# Fixed']);
    saved.set('1-1:0', 'older index text');
    const reread = await service.getCachedPage('A', 'text.pdf', 0);
    assert.equal(reread.text, '# Fixed');
    assert.equal(reread.revision, edited.revision);
    assert.equal(await service.getPageSpeechScript('A', 'text.pdf', 0, result.revision), null);
    assert.equal(await service.savePageSpeechScript('A', 'text.pdf', 0, result.revision, regenerated.scriptRevision, speech), null);
    assert.deepEqual(await service.getPageSpeechScript('A', 'text.pdf', 0, edited.revision), { sentences: null, scriptRevision: null });
    await assert.rejects(service.savePageText('A', 'text.pdf', 0, result.revision, 'stale'), { status: 409 });
    stamp = '2-1';
    assert.equal(await service.getCachedPage('A', 'text.pdf', 0), null);
    await assert.rejects(service.savePageText('A', 'text.pdf', 0, edited.revision, 'old PDF'), { status: 409 });
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('indexed scan pages share a source check and new pages verify the source before saving', async () => {
  const { base } = await fixture();
  const sourcePath = path.join(base, 'scan.pdf');
  const pageCount = 20;
  await fs.writeFile(sourcePath, buildPdf({ labels: Array(pageCount).fill('Indexed page') }));
  const volume = createLibraryVolumeGuard({ maxInFlight: 12 });
  const events = [];
  const indexed = new Set(Array.from({ length: pageCount - 2 }, (_, index) => index));
  const saved = [];
  let checks = 0;
  let source = 'current';
  let service;
  const { submit } = inlineScheduler(() => service);
  service = createOcrService({
    resolveSourcePath: async () => sourcePath,
    sourceStamps: () => volume.run(async () => {
      const check = ++checks;
      await delay(5);
      if (check > 2 && source === 'busy') throw new LibraryOfflineError('The library volume is busy.');
      const stamp = check > 2 && source === 'changed' ? '2-1' : '1-1';
      return { cacheStamp: stamp, stamp };
    }),
    submit,
    cacheRoot: path.join(base, 'ocr'),
    resolveVisionServer: async () => ({ ...visionServer, ocrConcurrency: pageCount }),
    log: (line) => { if (line.startsWith('scan ')) events.push(JSON.parse(line.slice(5))); },
    pageSearchIndex: {
      listBooks: async () => [],
      listPages: async (_folder, _filename, _stamp, pageIndex) => indexed.has(pageIndex) ? [pageIndex] : [],
      async save(_folder, _filename, stamp, pageIndex) {
        assert.equal(stamp, '1-1');
        assert.ok(!indexed.has(pageIndex));
        indexed.add(pageIndex);
        saved.push(pageIndex);
      },
    },
  });
  const scan = service.scan;
  async function run() {
    checks = 0;
    const { id } = scan.start('A', 'scan.pdf', 1);
    const deadline = Date.now() + 5_000;
    let job;
    do {
      assert.ok(Date.now() < deadline, 'Timed out waiting for the scan');
      await delay(5);
      job = scan.get('A', 'scan.pdf');
    } while (job.status !== 'completed' && job.status !== 'failed');
    return { job, failure: events.find((event) => event.jobId === id && event.stopsDispatch) };
  }
  try {
    const success = await run();
    assert.equal(success.job.status, 'completed');
    assert.equal(success.job.processedPages, pageCount);
    assert.equal(checks, 5);
    assert.deepEqual(saved.sort((left, right) => left - right), [18, 19]);
    assert.deepEqual(events.filter(({ phase, event }) => phase === 'verify-source' && event === 'page.phase').map(({ page }) => page).sort(), [19, 20]);

    source = 'busy';
    const busy = await run();
    assert.equal(busy.job.failure, 'error');
    assert.equal(busy.failure.errorCode, 'LIBRARY_OFFLINE');

    source = 'changed';
    indexed.clear();
    const changed = await run();
    assert.equal(changed.job.failure, 'source-changed');
    assert.equal(changed.failure.phase, 'verify-source');
    assert.deepEqual(saved, [18, 19]);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

async function interruptedScan(t, { failAt = 3, afterWait, failIndex = false } = {}) {
  const { base, blankPdf } = await fixture();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  const saved = [];
  let checks = 0;
  const current = { stamp: '1-1', cacheStamp: '1-1' };
  const network = visionFetch();
  const { submit, submitted } = inlineScheduler(() => service);
  const service = createOcrService({
    resolveSourcePath: async () => blankPdf,
    sourceStamps: async () => {
      checks++;
      // Initial resolution, post-count verification, then post-OCR verification.
      if (checks === failAt) throw new LibraryOfflineError('private-source-path', 'busy');
      if (checks > failAt && afterWait) return afterWait();
      return current;
    },
    submit, cacheRoot: path.join(base, 'ocr'), resolveVisionServer: async () => visionServer,
    request: network.request,
    log(line) { if (line.startsWith('scan ')) events.push(JSON.parse(line.slice(5))); },
    pageSearchIndex: {
      listBooks: async () => [], listPages: async () => saved.length ? [0] : [],
      async save(_folder, _filename, stamp, index, text) {
        if (failIndex) throw new LibraryOfflineError('private-index-path', 'io');
        saved.push({ stamp, index, text });
      },
    },
  });
  const scan = service.scan;
  const { id } = scan.start('A', 'blank.pdf', 1);
  const job = () => scan.get('A', 'blank.pdf');
  const cancel = () => scan.cancel('A', 'blank.pdf', id);
  const waits = () => events.filter(e => (e.step ?? e.phase) === 'verify-source-wait' &&
    (e.event === 'job.preparing' || e.event === 'page.phase'));
  async function until(condition) {
    const deadline = Date.now() + 5000;
    while (!condition()) {
      assert.ok(Date.now() < deadline, 'Timed out waiting for scan progress');
      await settle();
    }
  }
  t.after(async () => {
    cancel();
    await until(() => ['failed', 'cancelled', 'completed'].includes(job().status));
    await fs.rm(base, { recursive: true, force: true });
  });
  await until(() => waits().length === 1);
  return { service, events, saved, submitted, calls: network.calls, job, cancel, waits, until, checks: () => checks,
    tick: () => t.mock.timers.tick(LIBRARY_VOLUME_COOLDOWN_MS) };
}

test('scan rechecks the source outside the writer without repeating page count, rendering or OCR', async t => {
  const s = await interruptedScan(t);
  assert.equal(s.waits()[0].volumeFailure, 'busy');
  assert.equal(s.waits()[0].retryDelayMs, LIBRARY_VOLUME_COOLDOWN_MS);
  await s.service.withPageEdit(async () => assert.equal(s.saved.length, 0));
  t.mock.timers.tick(LIBRARY_VOLUME_COOLDOWN_MS - 1);
  await settle();
  assert.equal(s.checks(), 3);
  t.mock.timers.tick(1);
  await s.until(() => s.job().status === 'completed');
  assert.equal(s.checks(), 4);
  assert.deepEqual(s.submitted.map(task => task.payload.pageIndex), [null, 0]);
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.saved, [{ stamp: '1-1', index: 0, text: '스캔된 글자' }]);
  assert.doesNotMatch(JSON.stringify(s.events), /private-source-path/);
});

test('a saved reader correction wins over OCR that was waiting for the source', async t => {
  const s = await interruptedScan(t);
  await s.service.markPageBlank('A', 'blank.pdf', 0, null);
  s.tick();
  await s.until(() => s.job().status === 'completed');
  assert.deepEqual(s.saved, []);
  const page = await s.service.getCachedPage('A', 'blank.pdf', 0);
  assert.equal(page.source, 'blank');
  assert.equal(page.edited, true);
  assert.equal(s.calls.length, 1);
});

test('a changed source during cooldown discards OCR and stops before writing', async t => {
  const s = await interruptedScan(t, { afterWait: () => ({ stamp: '1-1', cacheStamp: '2-1' }) });
  s.tick();
  await s.until(() => s.job().status === 'failed');
  assert.equal(s.job().failure, 'source-changed');
  assert.deepEqual(s.saved, []);
  assert.equal(s.calls.length, 1);
  assert.equal(s.waits().length, 1);
});

test('persistent offline errors stop after two cooldowns without writing or repeating OCR', async t => {
  const s = await interruptedScan(t, { afterWait() { throw new LibraryOfflineError('private-source-path', 'cooldown'); } });
  s.tick();
  await s.until(() => s.waits().length === 2);
  s.tick();
  await s.until(() => s.job().status === 'failed');
  assert.equal(s.checks(), 5);
  assert.equal(s.calls.length, 1);
  assert.equal(s.events.find(e => e.event === 'work.failed').volumeFailure, 'cooldown');
  assert.doesNotMatch(JSON.stringify(s.events), /private-source-path/);
  assert.deepEqual(s.saved, []);
});

test('reader polls share the account directory while editorial and batch reads remain fresh', async t => {
  const { base, blankPdf } = await fixture();
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const cacheRoot = path.join(base, 'ocr');
  await fs.mkdir(cacheRoot, { recursive: true });
  const { submit } = inlineScheduler(() => service);
  const service = createOcrService({
    resolveSourcePath: async () => blankPdf,
    sourceStamps: async () => ({ stamp: '1-1', cacheStamp: '1-1' }),
    pageSearchIndex: { listPages: async () => [], save: async () => {} },
    submit, cacheRoot,
  });
  const readdir = fs.readdir.bind(fs);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let scans = 0;
  t.mock.method(fs, 'readdir', async (dir, ...args) => {
    if (dir !== cacheRoot) return readdir(dir, ...args);
    const count = ++scans;
    if (count === 1) throw Object.assign(new Error('offline'), { code: 'EIO' });
    const names = await readdir(dir, ...args);
    if (count === 2) {
      started.resolve();
      await release.promise;
    }
    return names;
  });
  const display = (name = 'a.pdf') => service.listScanPages('A', name, 'display');
  await assert.rejects(display(), /offline/);
  const reading = Promise.all([display(), display('b.pdf'), display()]);
  await started.promise;
  const saved = await service.markPageBlank('A', 'a.pdf', 0, null);
  release.resolve();
  const results = await reading;
  assert.deepEqual(results.map(x => x.blankPages), [[0], [], [0]]);
  assert.deepEqual((await display()).blankPages, [0]);
  assert.equal(scans, 2);
  await service.deletePageText('A', 'a.pdf', 0, saved.revision);
  assert.deepEqual((await display()).blankPages, []);
  assert.equal(scans, 2);
  await service.listScanPages('A', 'a.pdf');
  assert.equal(scans, 3);
});

test('the post-count check resumes before dispatching the first page', async t => {
  const s = await interruptedScan(t, { failAt: 2 });
  assert.equal(s.calls.length, 0);
  s.tick();
  await s.until(() => s.job().status === 'completed');
  assert.deepEqual(s.submitted.map(task => task.payload.pageIndex), [null, 0]);
  assert.equal(s.calls.length, 1);
  assert.equal(s.saved.length, 1);
});

test('initial source lookup waits for the volume without starting a worker', async t => {
  const s = await interruptedScan(t, { failAt: 1 });
  assert.equal(s.submitted.length, 0);
  s.tick();
  await s.until(() => s.job().status === 'completed');
  assert.deepEqual(s.submitted.map(task => task.payload.pageIndex), [null, 0]);
  assert.equal(s.saved.length, 1);
});

for (const failAt of [1, 2, 3]) {
  test(`cancelling a scan at source check ${failAt} interrupts the cooldown immediately`, async t => {
    const s = await interruptedScan(t, { failAt });
    s.cancel();
    await s.until(() => s.job().status === 'cancelled');
    s.tick();
    await settle();
    assert.equal(s.checks(), failAt);
    assert.equal(s.events.some(e => e.event === 'work.failed'), false);
    assert.deepEqual(s.saved, []);
  });
}

test('an offline error in the index writer still follows normal page retry policy', async t => {
  const s = await interruptedScan(t, { failIndex: true });
  s.tick();
  await s.until(() => s.events.some(e => e.event === 'work.failed'));
  const failure = s.events.find(e => e.event === 'work.failed');
  assert.equal(failure.phase, 'index-write');
  assert.equal(failure.retryScheduled, true);
  assert.equal(s.waits().length, 1);
  assert.equal(s.calls.length, 1);
});

test('document scan serializes index writes and retries a failed write from cache', async () => {
  const { base } = await fixture();
  const sourcePath = path.join(base, 'scan.pdf');
  await fs.writeFile(sourcePath, buildPdf({ labels: ['', '', 'Later page'] }));
  const visionCalls = [];
  const logs = [];
  const allowFirstSave = Promise.withResolvers();
  const saves = [];
  const stored = new Set();
  const changes = [];
  let activeSaves = 0;
  let maxSaves = 0;
  let service;
  const { submit, submitted } = inlineScheduler(() => service);
  const response = () => new Response(JSON.stringify({
    choices: [{ message: { content: 'Scanned fixture text' } }],
  }));
  const waitFor = async (condition) => {
    const deadline = Date.now() + 5_000;
    while (!condition()) {
      assert.ok(Date.now() < deadline, 'Timed out waiting for scan progress');
      await delay(10);
    }
  };
  service = createOcrService({
    resolveSourcePath: async () => sourcePath,
    sourceStamps: async () => ({ cacheStamp: '1-1', stamp: '1-1' }),
    submit,
    cacheRoot: path.join(base, 'ocr'),
    resolveVisionServer: async () => ({ ...visionServer, ocrConcurrency: 2 }),
    request: () => new Promise((resolve) => visionCalls.push(resolve)),
    log: (line) => logs.push(line),
    onPageChanged(change) {
      changes.push({ ...change, indexed: stored.has(change.pageIndex) });
    },
    pageSearchIndex: {
      listBooks: async () => [],
      listPages: async (_folder, _filename, _stamp, pageIndex) => [...stored].filter((page) => pageIndex === undefined || page === pageIndex),
      async save(_folder, _filename, _stamp, pageIndex) {
        saves.push(pageIndex);
        activeSaves += 1;
        maxSaves = Math.max(maxSaves, activeSaves);
        try {
          if (saves.length === 1) {
            await allowFirstSave.promise;
            throw new Error('DB unavailable');
          }
          stored.add(pageIndex);
        } finally {
          activeSaves -= 1;
        }
      },
    },
  });
  try {
    const { id } = service.scan.start('A', 'scan.pdf', 1);
    await waitFor(() => visionCalls.length === 2);
    assert.deepEqual(service.scan.get('A', 'scan.pdf').activePages, [1, 2]);
    visionCalls[0](response());
    await waitFor(() => saves.length === 1);
    const [failedIndex] = saves;
    visionCalls[1](response());
    await delay(40);
    assert.deepEqual(saves, [failedIndex], 'the second completed result waits for the single DB writer');
    allowFirstSave.resolve();
    await waitFor(() => service.scan.get('A', 'scan.pdf').status === 'completed');
    assert.deepEqual(saves.slice(0, 2), [failedIndex, 1 - failedIndex]);
    assert.equal(saves.filter((index) => index === failedIndex).length, 2);
    assert.deepEqual([...stored].sort(), [0, 1, 2]);
    assert.deepEqual(changes.filter(({ indexed }) => indexed).map(({ pageIndex }) => pageIndex).sort(), [0, 1, 2]);
    assert.equal(changes.find(({ indexed }) => !indexed)?.pageIndex, failedIndex, 'persisted page text is readable before the failed index write retries');
    assert.ok(changes.every(({ folder, filename, scan }) => folder === 'A' && filename === 'scan.pdf' && scan));
    assert.equal(maxSaves, 1);
    assert.equal(service.scan.get('A', 'scan.pdf').processedPages, 3);
    assert.equal(visionCalls.length, 2);
    assert.equal(submitted.filter(({ payload }) => payload.pageIndex === failedIndex).length, 1);
    const cached = await service.getCachedPage('A', 'scan.pdf', 1 - failedIndex);
    assert.equal(cached?.text, 'Scanned fixture text');
    assert.equal(cached?.source, 'vision');
    const events = logs.filter((line) => line.startsWith('scan ')).map((line) => JSON.parse(line.slice(5)));
    assert.ok(events.every((event) => event.jobId === id));
    const failure = events.find(({ event }) => event === 'work.failed');
    assert.deepEqual([failure.phase, failure.page, failure.stopsDispatch, failure.retryScheduled], ['index-write', failedIndex + 1, false, true]);
    assert.deepEqual(events.filter(({ event }) => event === 'page.dispatched').map(({ page }) => page), [1, 2, 3, failedIndex + 1]);
    assert.equal(events.at(-1).status, 'completed');
  } finally {
    allowFirstSave.resolve();
    for (const deliver of visionCalls) deliver(response());
    const pending = service.scan.get('A', 'scan.pdf');
    if (pending?.status === 'running') service.scan.cancel('A', 'scan.pdf', pending.id);
    await waitFor(() => service.scan.get('A', 'scan.pdf')?.activePages.length === 0);
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('scan retries vision deadlines three times and keeps exhausted pages out of the result', async () => {
  const { base } = await fixture();
  const sourcePath = path.join(base, 'scan.pdf');
  await fs.writeFile(sourcePath, buildPdf({ labels: ['', '', 'Later page'] }));
  const requests = [];
  const events = [];
  const stored = new Set();
  const timeout = () => new DOMException('unlogged upstream details', 'TimeoutError');
  let service;
  const { submit } = inlineScheduler(() => service);
  service = createOcrService({
    resolveSourcePath: async () => sourcePath,
    sourceStamps: async () => ({ cacheStamp: '1-1', stamp: '1-1' }),
    submit,
    cacheRoot: path.join(base, 'ocr'),
    resolveVisionServer: async () => ({ ...visionServer, baseUrl: 'http://user:secret@ai.test/private?key=secret', ocrConcurrency: 2 }),
    request: async () => {
      const { page, attempt } = events.at(-1);
      if (page === 1 && attempt === 2) {
        return new Response('data: {"error":{"message":"unlogged upstream details"}}\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      if (attempt > 1) {
        if (page === 1) throw timeout();
        return new Response(JSON.stringify({ choices: [{ message: { content: 'Recovered text' } }] }));
      }
      const request = Promise.withResolvers();
      requests.push(request);
      return request.promise;
    },
    log: (line) => {
      if (line.startsWith('scan ')) events.push(JSON.parse(line.slice(5)));
    },
    pageSearchIndex: {
      listBooks: async () => [],
      listPages: async (_folder, _filename, _stamp, pageIndex) => [...stored].filter((page) => pageIndex === undefined || page === pageIndex),
      async save(_folder, _filename, _stamp, pageIndex) { stored.add(pageIndex); },
    },
  });
  const waitFor = async (condition) => {
    const deadline = Date.now() + 12_000;
    while (!condition()) {
      assert.ok(Date.now() < deadline, 'Timed out waiting for scan diagnostics');
      await delay(10);
    }
  };
  try {
    const { id } = service.scan.start('A', 'scan.pdf', 1);
    await waitFor(() => requests.length === 2);
    for (const request of requests) request.reject(timeout());
    await waitFor(() => service.scan.get('A', 'scan.pdf').status === 'completed');
    const job = service.scan.get('A', 'scan.pdf');
    assert.equal(job.processedPages, 2);
    assert.equal(job.failedPage, undefined);
    assert.equal(job.failure, undefined);
    assert.deepEqual([...stored].sort(), [1, 2]);

    assert.ok(events.every((event) => event.jobId === id));
    const dispatched = events.filter(({ event }) => event === 'page.dispatched');
    assert.deepEqual(dispatched.slice(0, 3).map(({ page, attempt }) => [page, attempt]), [[1, 1], [2, 1], [3, 1]]);
    assert.deepEqual(dispatched.filter(({ page }) => page === 1).map(({ attempt }) => attempt), [1, 2, 3, 4]);
    assert.deepEqual(dispatched.filter(({ page }) => page === 2).map(({ attempt }) => attempt), [1, 2]);
    assert.ok(dispatched.every(({ active, concurrency }) => active <= concurrency));
    const started = events.filter(({ event, phase }) => event === 'page.phase' && phase === 'vision-request');
    assert.equal(started.length, 6);
    assert.ok(started.every(({ endpoint, timeoutMs, previousPhase }) => endpoint === 'http://ai.test' && timeoutMs === 5_000 && previousPhase === 'vision-queued'));
    assert.deepEqual(started.slice(0, 2).map(({ visionActive }) => visionActive), [1, 2]);
    const failures = events.filter(({ event }) => event === 'work.failed');
    assert.equal(failures.length, 5);
    const streamFailure = failures.find(({ page, attempt }) => page === 1 && attempt === 2);
    assert.deepEqual([streamFailure.phase, streamFailure.failureKind, streamFailure.httpStatus], ['vision-response', 'upstream-error', 200]);
    assert.ok(failures.filter((failure) => failure !== streamFailure).every(({ phase, errorName }) => phase === 'vision-request' && errorName === 'TimeoutError'));
    assert.ok(failures.every(({ stopsDispatch }) => !stopsDispatch));
    assert.deepEqual(failures.filter(({ page }) => page === 1).map(({ attempt, retryScheduled, retryExhausted }) => [attempt, retryScheduled, retryExhausted]), [
      [1, true, false], [2, true, false], [3, true, false], [4, false, true],
    ]);
    const firstFailure = failures.find(({ page, attempt }) => page === 1 && attempt === 1);
    const firstRetry = dispatched.find(({ page, attempt }) => page === 1 && attempt === 2);
    assert.ok(firstRetry.elapsedMs - firstFailure.elapsedMs >= 900);
    assert.equal(events.at(-1).event, 'job.finished');
    assert.equal(events.at(-1).status, 'completed');
    assert.doesNotMatch(JSON.stringify(events), /secret|unlogged upstream details/);
  } finally {
    for (const request of requests) request.reject(timeout());
    const pending = service.scan.get('A', 'scan.pdf');
    if (pending?.status === 'running') service.scan.cancel('A', 'scan.pdf', pending.id);
    await waitFor(() => service.scan.get('A', 'scan.pdf')?.activePages.length === 0);
    await fs.rm(base, { recursive: true, force: true });
  }
});

function retryScanFixture(t, pageCount, concurrency, recognizePage) {
  let now = 0;
  const dispatches = [];
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scan = createOcrScan({
    resolveDocument: async (folder, filename) => ({ folder, filename, sourcePath: filename, stamp: '1-1', cacheStamp: '1-1' }),
    assertCurrent: async () => {},
    prepare: async () => pageCount,
    listIndexedPages: async () => [],
    recognizePage,
    concurrency: async () => concurrency,
    log(line) {
      const { event, page, attempt, active } = JSON.parse(line.slice(5));
      if (event !== 'page.dispatched') return;
      assert.ok(active <= concurrency);
      dispatches.push([page, attempt]);
    },
  });
  return {
    scan, dispatches,
    async tick(ms) { now += ms; t.mock.timers.tick(ms); await settle(); },
  };
}

test('a one-slot scan alternates ready retries with fresh pages', async t => {
  const firstFresh = Promise.withResolvers();
  const calls = new Map();
  const { scan, dispatches, tick } = retryScanFixture(t, 6, 1, async (_document, index) => {
    const attempt = (calls.get(index) ?? 0) + 1;
    calls.set(index, attempt);
    if (attempt === 1 && index < 2) throw new AiModelRequestError('transient-transport', 'Retryable');
    if (index === 2) await firstFresh.promise;
  });
  scan.start('A', 'one-slot.pdf', 1);
  await settle();
  assert.deepEqual(dispatches, [[1, 1], [2, 1], [3, 1]]);
  await tick(1_000);
  firstFresh.resolve();
  await settle();
  assert.deepEqual(dispatches, [[1, 1], [2, 1], [3, 1], [1, 2], [4, 1], [2, 2], [5, 1], [6, 1]]);
  assert.equal(scan.get('A', 'one-slot.pdf').processedPages, 6);
});

test('parallel scan limits early retries to one and fills available slots after the last fresh dispatch', async t => {
  const held = new Map();
  const failed = new Set();
  const { scan, dispatches, tick } = retryScanFixture(t, 7, 3, async (_document, index) => {
    const page = index + 1;
    if (page <= 2 && !failed.has(page)) {
      failed.add(page);
      throw new AiModelRequestError('transient-transport', 'Retryable');
    }
    const pending = Promise.withResolvers();
    held.set(page, pending);
    await pending.promise;
  });
  scan.start('A', 'parallel.pdf', 1);
  await settle();
  assert.deepEqual(dispatches, [[1, 1], [2, 1], [3, 1], [4, 1], [5, 1]]);
  await tick(1_000);
  held.get(3).resolve();
  await settle();
  held.get(4).resolve();
  await settle();
  held.get(5).resolve();
  await settle();
  assert.deepEqual(dispatches.slice(5), [[1, 2], [6, 1], [7, 1]]);
  assert.deepEqual(scan.get('A', 'parallel.pdf').activePages, [1, 6, 7]);
  held.get(6).resolve();
  await settle();
  assert.deepEqual(dispatches.at(-1), [2, 2]);
  assert.deepEqual(scan.get('A', 'parallel.pdf').activePages, [1, 7, 2]);
  for (const pending of held.values()) pending.resolve();
  await settle();
  assert.equal(scan.get('A', 'parallel.pdf').processedPages, 7);
});

test('a retry with an earlier ready time reschedules the wake even when queued later', async t => {
  const secondPage = Promise.withResolvers();
  const attempts = new Map();
  const { scan, dispatches, tick } = retryScanFixture(t, 2, 2, async (_document, index) => {
    const attempt = (attempts.get(index) ?? 0) + 1;
    attempts.set(index, attempt);
    if (index === 1 && attempt === 1) await secondPage.promise;
    if (attempt <= (index === 0 ? 2 : 1)) throw new AiModelRequestError('transient-transport', 'Retryable');
  });
  scan.start('A', 'ready-time.pdf', 1);
  await settle();
  await tick(1_000);
  assert.deepEqual(dispatches, [[1, 1], [2, 1], [1, 2]]);
  await tick(100);
  secondPage.resolve();
  await settle();
  await tick(999);
  assert.equal(dispatches.length, 3);
  await tick(1);
  assert.deepEqual(dispatches.at(-1), [2, 2]);
  await tick(900);
  assert.deepEqual(dispatches.at(-1), [1, 3]);
  assert.equal(scan.get('A', 'ready-time.pdf').status, 'completed');
});

test('scan skips invalid model input and backs off unavailable or interrupted requests', { timeout: 12_000 }, async () => {
  const finished = Promise.withResolvers();
  const events = [];
  const calls = [];
  const modelErrors = [
    new AiModelRequestError('model-unavailable', 'Private upstream details', { httpStatus: 400, code: 'model_not_loaded', backend: 'vision.worker-1' }),
    new AiModelRequestError('transient-transport', 'Private upstream details', { httpStatus: 502, code: 'ECONNRESET', backend: 'vision.worker-1' }),
    new AiModelRequestError('transient-transport', 'Private upstream details', { backend: 'vision.worker-1' }),
  ];
  const scan = createOcrScan({
    resolveDocument: async (folder, filename) => ({ folder, filename, sourcePath: filename, stamp: '1-1', cacheStamp: '1-1' }),
    assertCurrent: async () => {},
    prepare: async () => 3,
    listIndexedPages: async () => [],
    async recognizePage(_document, pageIndex, trace) {
      calls.push(pageIndex);
      trace('vision-response');
      if (pageIndex === 0) {
        throw new AiModelRequestError('request-invalid', 'Private upstream details', { httpStatus: 400, backend: 'https://private.example' });
      }
      if (pageIndex === 1 && modelErrors.length) throw modelErrors.shift();
    },
    concurrency: async () => 1,
    log(line) {
      const event = JSON.parse(line.slice(5));
      events.push(event);
      if (event.event === 'job.finished') finished.resolve();
    },
  });
  scan.start('A', 'models.pdf', 1);
  await finished.promise;
  const job = scan.get('A', 'models.pdf');
  assert.equal(job.status, 'completed');
  assert.equal(job.processedPages, 2);
  assert.deepEqual(calls, [0, 1, 2, 1, 1, 1]);
  const failures = events.filter(({ event }) => event === 'work.failed');
  assert.equal(failures.length, 4);
  const [invalid, ...retried] = failures;
  assert.deepEqual([invalid.page, invalid.failureKind, invalid.httpStatus, invalid.retryScheduled, invalid.retryExhausted, invalid.backend], [1, 'request-invalid', 400, false, false, undefined]);
  assert.deepEqual(retried.map(({ failureKind, httpStatus, errorCode, backend, retryDelayMs }) => [failureKind, httpStatus, errorCode, backend, retryDelayMs]), [
    ['model-unavailable', 400, 'model_not_loaded', 'vision.worker-1', 1_000],
    ['transient-transport', 502, 'ECONNRESET', 'vision.worker-1', 2_000],
    ['transient-transport', undefined, undefined, 'vision.worker-1', 4_000],
  ]);
  for (const failure of retried) {
    const next = events.find(({ event, page, attempt }) => event === 'page.dispatched' && page === 2 && attempt === failure.attempt + 1);
    assert.ok(next.elapsedMs - failure.elapsedMs >= failure.retryDelayMs - 5);
  }
  assert.doesNotMatch(JSON.stringify(events), /Private upstream details|private\.example/);
});

test('cancelling a document scan drops its delayed retry without blocking another book', async () => {
  const retryQueued = Promise.withResolvers();
  const otherFinished = Promise.withResolvers();
  const calls = [];
  let firstId;
  let otherId;
  const scan = createOcrScan({
    resolveDocument: async (folder, filename) => ({ folder, filename, sourcePath: filename, stamp: '1-1', cacheStamp: '1-1' }),
    assertCurrent: async () => {},
    prepare: async () => 1,
    listIndexedPages: async () => [],
    async recognizePage({ filename }, _pageIndex, trace) {
      trace('page-text');
      calls.push(filename);
      if (filename === 'first.pdf') throw new AiModelRequestError('model-unavailable', 'Model is loading');
    },
    concurrency: async () => 1,
    log(line) {
      const event = JSON.parse(line.slice(5));
      if (event.jobId === firstId && event.retryScheduled) retryQueued.resolve();
      if (event.jobId === otherId && event.event === 'job.finished') otherFinished.resolve();
    },
  });
  firstId = scan.start('A', 'first.pdf', 1).id;
  await retryQueued.promise;
  assert.equal(scan.get('A', 'first.pdf').status, 'running');
  assert.deepEqual(scan.get('A', 'first.pdf').activePages, []);
  assert.equal(scan.cancel('A', 'first.pdf', firstId).status, 'cancelled');

  otherId = scan.start('A', 'other.pdf', 1).id;
  await otherFinished.promise;
  assert.equal(scan.get('A', 'other.pdf').status, 'completed');
  await delay(1_050);
  assert.deepEqual(calls, ['first.pdf', 'other.pdf']);
  assert.equal(scan.get('A', 'first.pdf').processedPages, 0);
});

test('marking an OCR page blank persists a status, removes indexed text and is reversible', async (t) => {
  const { base, textPdf } = await fixture();
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  await fs.writeFile(textPdf, buildPdf({ labels: ['First page', 'Second page'] }));
  const indexed = new Map();
  const changes = [];
  const cacheRoot = path.join(base, 'ocr');
  let service;
  const scheduler = inlineScheduler(() => service);
  service = createOcrService({
    resolveSourcePath: async () => textPdf,
    sourceStamps: async () => ({ cacheStamp: '1-1', stamp: '1-1' }),
    submit: scheduler.submit,
    cacheRoot,
    onPageChanged: (change) => changes.push(change),
    request: async () => { assert.fail('marking blank must not invoke a model'); },
    pageSearchIndex: {
      listBooks: async () => [{ folder: 'A', filename: 'text.pdf' }],
      save: async (_folder, _filename, _stamp, page, text) => indexed.set(page, text),
      removePage: async (_folder, _filename, _stamp, page) => indexed.delete(page),
      readPage: async (_folder, _filename, _stamp, page) => indexed.get(page) ?? null,
      listPages: async (_folder, _filename, _stamp, page) => page === undefined
        ? [...indexed.keys()] : indexed.has(page) ? [page] : [],
    },
  });
  const app = express().use(express.json()).use('/api/ocr', createOcrRouter(service));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/ocr/page`;
  const scanPages = () => fetch(`http://127.0.0.1:${server.address().port}/api/ocr/scan/pages?folder=A&filename=text.pdf`).then((r) => r.json());
  const write = (fields) => fetch(url, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder: 'A', filename: 'text.pdf', pageIndex: 0, source: 'blank', revision: null, ...fields }),
  });

  assert.equal((await write({ text: 'OCR 결과 없음' })).status, 400, 'the blank command takes no text');
  assert.equal((await write({ pageIndex: 2 })).status, 400, 'reject pages outside the PDF');
  const response = await write({});
  assert.equal(response.status, 200);
  const blank = await response.json();
  assert.equal(blank.source, 'blank');
  assert.equal(blank.text, '');
  assert.equal(blank.edited, true);
  assert.equal(blank.pageCount, 2);
  assert.equal(changes.at(-1).revision, blank.revision);
  assert.equal((await (await write({})).json()).revision, blank.revision, 'retry is idempotent');
  assert.ok(scheduler.submitted.every(({ payload }) => payload.pageIndex === null), 'only the page count was read');
  const saved = await fetch(url + '?folder=A&filename=text.pdf&pageIndex=0').then((r) => r.json());
  assert.equal((await service.loadPageTextLayer('A', 'text.pdf', 0)).revision, blank.revision);
  assert.equal(saved.revision, blank.revision);
  const cachePath = path.join(cacheRoot, pageOcrCacheName('A', 'text.pdf', 'v2-1-1', 0));
  assert.equal(JSON.parse(await fs.readFile(cachePath, 'utf8')).text, '');
  assert.deepEqual([...indexed], []);
  assert.deepEqual(await scanPages(), { pages: [], blankPages: [0] });

  const prior = await service.recognizePage('A', 'text.pdf', 1);
  assert.equal(indexed.get(1), 'Second page');
  assert.deepEqual(await scanPages(), { pages: [1], blankPages: [0] });
  assert.equal((await write({ pageIndex: 1 })).status, 409, 'a concurrent result cannot be overwritten with a null revision');
  assert.equal((await write({ pageIndex: 1, revision: prior.revision })).status, 200);
  assert.deepEqual([...indexed], []);
  assert.deepEqual(await scanPages(), { pages: [], blankPages: [0, 1] });

  const scanned = new Promise((resolve) => {
    const timer = setInterval(() => {
      if (service.scan.get('A', 'text.pdf')?.status !== 'running') { clearInterval(timer); resolve(); }
    }, 10);
    t.after(() => clearInterval(timer));
  });
  service.scan.start('A', 'text.pdf', 1);
  await scanned;
  assert.equal(service.scan.get('A', 'text.pdf').status, 'completed');
  assert.deepEqual([...indexed], [], 'a document scan does not index blank pages');
  assert.ok(scheduler.submitted.filter(({ payload }) => payload.pageIndex !== null).length === 1);
  assert.equal((await service.recognizePage('A', 'text.pdf', 0, undefined, undefined, 'empty')).revision, blank.revision);

  await service.deletePageText('A', 'text.pdf', 0, blank.revision);
  assert.equal(await service.getCachedPage('A', 'text.pdf', 0), null);
  assert.deepEqual(await scanPages(), { pages: [], blankPages: [1] });
  assert.equal((await service.recognizePage('A', 'text.pdf', 0)).text, 'First page');
});

test('vision OCR waits five minutes for text, then keeps streaming within the configured timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const image = { bytes: Buffer.from('page fixture'), type: 'image/png' };
  const encoder = new TextEncoder();
  const stream = () => {
    const opened = Promise.withResolvers();
    const request = async (_url, { signal }) => new Response(new ReadableStream({
      start(controller) {
        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        const send = (choice) => controller.enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [choice] }) + '\n\n'));
        send({ delta: { reasoning_content: 'Reading the image' } });
        opened.resolve({ signal, send, close: () => controller.close() });
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } });
    return { result: recognizeImageText({ ...visionServer, timeoutMs: 20 * 60_000 }, image, request), opened: opened.promise };
  };

  const delayed = stream();
  const first = await delayed.opened;
  await settle();
  t.mock.timers.tick(299_999);
  assert.equal(first.signal.aborted, false);
  first.send({ delta: { content: 'Delayed OCR text' } });
  await settle();
  t.mock.timers.tick(60_000);
  assert.equal(first.signal.aborted, false, 'the response can continue past five minutes');
  first.send({ delta: { content: ' continues' }, finish_reason: 'stop' });
  first.close();
  assert.equal(await delayed.result, 'Delayed OCR text continues');

  const missingText = stream();
  const rejected = assert.rejects(missingText.result, { code: 'OCR_FIRST_TEXT_TIMEOUT' });
  const second = await missingText.opened;
  await settle();
  t.mock.timers.tick(299_999);
  assert.equal(second.signal.aborted, false);
  t.mock.timers.tick(1);
  await rejected;
});

test('document OCR saves no-text pages, closes the model stream and never scans them again', { timeout: 8_000 }, async (t) => {
  const { base, blankPdf } = await fixture();
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const emptyPdf = await PDFDocument.create();
  emptyPdf.addPage();
  const emptyPath = path.join(base, 'empty.pdf');
  await fs.writeFile(emptyPath, await emptyPdf.save());
  const disconnected = Promise.withResolvers();
  const calls = [];
  const model = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks)));
    res.on('close', disconnected.resolve);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const content of ['[[PDFIT_', 'NO_BODY_TEXT]]']) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
    }
  });
  model.listen(0, '127.0.0.1');
  t.after(() => { model.closeAllConnections(); model.close(); });
  await once(model, 'listening');
  const finished = new EventEmitter();
  const indexed = [];
  let service;
  const scheduler = inlineScheduler(() => service);
  service = createOcrService({
    resolveSourcePath: async (_, name) => name === 'empty.pdf' ? emptyPath : blankPdf,
    sourceStamps: async () => ({ cacheStamp: '1-1', stamp: '1-1' }),
    submit: scheduler.submit,
    resolveVisionServer: async () => ({ ...visionServer, baseUrl: `http://127.0.0.1:${model.address().port}` }),
    cacheRoot: path.join(base, 'ocr'),
    pageSearchIndex: { listPages: async () => [], save: async (...entry) => indexed.push(entry) },
    log(line) {
      const event = JSON.parse(line.slice(5));
      if (event.event === 'job.finished') finished.emit(event.jobId, event);
    },
  });
  for (const name of ['empty.pdf', 'patterned.pdf', 'patterned.pdf']) {
    const job = service.scan.start('A', name, 1);
    const [result] = await once(finished, job.id);
    assert.equal(result.status, 'completed');
    assert.equal(result.processedPages, 1);
    const saved = await service.getCachedPage('A', name, 0);
    assert.equal(saved.source, 'blank');
    assert.equal(saved.text, '');
    assert.deepEqual(await service.listScanPages('A', name), { pages: [], blankPages: [0] });
  }
  await disconnected.promise;
  assert.equal(calls.length, 1, 'a PDF with no drawing operators and a previously confirmed blank page need no model');
  assert.match(calls[0].messages[0].content[0].text, /watermarks/);
  assert.ok(!Object.hasOwn(calls[0], 'max_tokens'));
  assert.deepEqual(indexed, []);
  assert.equal((await service.recognizePage('A', 'patterned.pdf', 0, undefined, undefined, 'empty')).source, 'blank');
  assert.equal(calls.length, 1);
});

test('cancelling a document scan disconnects a running inference and releases its slot', { timeout: 8_000 }, async (t) => {
  const { base, blankPdf } = await fixture();
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const disconnected = Promise.withResolvers();
  let calls = 0;
  const model = createServer((req, res) => {
    req.resume();
    calls += 1;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (calls === 1) {
      res.on('close', disconnected.resolve);
      res.write('data: {"choices":[{"delta":{"reasoning_content":"Still working."}}]}\n\n');
    } else {
      res.end('data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n');
    }
  });
  model.listen(0, '127.0.0.1');
  t.after(() => { model.closeAllConnections(); model.close(); });
  await once(model, 'listening');
  const events = [];
  const log = new EventEmitter();
  let service;
  const scheduler = inlineScheduler(() => service);
  service = createOcrService({
    resolveSourcePath: async () => blankPdf,
    sourceStamps: async () => ({ cacheStamp: '1-1', stamp: '1-1' }),
    submit: scheduler.submit,
    resolveVisionServer: async () => ({ ...visionServer, baseUrl: `http://127.0.0.1:${model.address().port}`, timeoutMs: 60_000 }),
    cacheRoot: path.join(base, 'ocr'),
    pageSearchIndex: { listPages: async () => [], save: async () => assert.fail('aborted and truncated results must not be indexed') },
    log(line) {
      const event = JSON.parse(line.slice(5));
      events.push(event);
      log.emit(`${event.jobId}:${event.phase ?? event.event}`, event);
    },
  });
  const first = service.scan.start('A', 'first.pdf', 1);
  await once(log, `${first.id}:vision-response`);
  const second = service.scan.start('A', 'second.pdf', 1);
  const firstFinished = once(log, `${first.id}:job.finished`);
  const secondFinished = once(log, `${second.id}:job.finished`);
  service.scan.cancel('A', 'first.pdf', first.id);
  const [[result]] = await Promise.all([firstFinished, disconnected.promise]);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.processedPages, 0);
  assert.equal(await service.getCachedPage('A', 'first.pdf', 0), null);
  await secondFinished;
  assert.equal(await service.getCachedPage('A', 'second.pdf', 0), null);
  assert.equal(calls, 2);
  assert.ok(events.some((event) => event.jobId === first.id && event.outcome === 'aborted'));
  assert.ok(events.some((event) => event.jobId === second.id && event.failureKind === 'output-limit' && !event.retryScheduled));
});

test('a waited-for page task is part of every plan, so a periodic plan cannot drop it', async () => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-ocr-plan-'));
  try {
  const held = [];
  const service = createOcrService({
    resolveSourcePath: async () => '/x.pdf',
    sourceStamps: async () => ({ cacheStamp: '1-1', stamp: '1-1' }),
    submit: (task) => { held.push(task); return 'queued'; },
    cacheRoot,
  });
  const pending = service.recognizePage('A', 'x.pdf', 2);
  for (let i = 0; i < 200 && held.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(held.length, 1, 'the request reached the queue');
  const plan = await service.definition.plan();
  assert.deepEqual(plan.map((task) => task.key), [held[0].key]);
  assert.equal(plan[0].payload.pageIndex, 2);
  service.definition.onSettled({ key: held[0].key, payload: held[0].payload }, { ok: true, result: { text: 'done', itemCount: 1, matchedItems: 1, pageCount: 3, pageWidth: 1, pageHeight: 1 }, durationMs: 1 });
  assert.equal((await pending).text, 'done');
  assert.deepEqual(await service.definition.plan(), [], 'a settled request leaves the plan');
  } finally {
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('clip OCR: text layer, then the clip image through the vision model, with failure states', async () => {
  const { base, textPdf, blankPdf } = await fixture();
  try {
    const clipImage = path.join(base, 'capture.jpg');
    await fs.writeFile(clipImage, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    const records = new Map();
    const saved = [];
    const changes = [];
    const store = {
      listBookmarksWithOcrStatus: async (status) => [...records.values()].filter((record) => record.ocr?.status === status),
      getBookmark: async (id) => records.get(id) ?? null,
      setBookmarkOcr: async (id, ocr) => { saved.push([id, ocr]); const record = records.get(id); if (record) record.ocr = { ...ocr, updatedAt: 'now' }; return true; },
      imagePath: () => clipImage,
    };
    const bookmark = (id, filename, rect) => ({ id, folder: 'A', filename, pageIndex: 0, rect, imageUrl: `/api/bookmark-assets/${id}/capture.jpg` });
    let network = visionFetch({ answer: '클립 글자' });
    let vision = visionServer;
    let service;
    const scheduler = inlineScheduler(() => service);
    service = createOcrService({
      resolveSourcePath: async (folder, filename) => ({ 'text.pdf': textPdf, 'blank.pdf': blankPdf })[filename] ?? null,
      sourceStamps: async () => ({ cacheStamp: '1-1', stamp: '1-1' }),
      submit: scheduler.submit,
      resolveVisionServer: async () => vision,
      cacheRoot: path.join(base, 'ocr'),
      bookmarks: store,
      onBookmarkChanged: (change) => changes.push(change),
      request: (...args) => network.request(...args),
    });
    const settle = async (id) => { for (let i = 0; i < 200 && records.get(id).ocr?.status === 'pending'; i += 1) await new Promise((resolve) => setTimeout(resolve, 10)); return records.get(id).ocr; };

    records.set('t', bookmark('t', 'text.pdf', { x: 0, y: 160, width: 300, height: 60 }));
    assert.equal(await service.enqueueBookmark(records.get('t')), true);
    assert.deepEqual(saved[0], ['t', { status: 'pending', text: null, source: null, error: null }], 'marked pending before it runs');
    assert.deepEqual(await settle('t'), { status: 'done', text: 'PDFit OCR', source: 'text-layer', error: null, updatedAt: 'now' });
    assert.deepEqual(changes, Array(2).fill({ folder: 'A', filename: 'text.pdf', id: 't' }));
    assert.equal(network.calls.length, 0);

    records.set('v', bookmark('v', 'blank.pdf', { x: 0, y: 0, width: 300, height: 100 }));
    await service.enqueueBookmark(records.get('v'));
    assert.deepEqual(await settle('v'), { status: 'done', text: '클립 글자', source: 'vision', error: null, updatedAt: 'now' });
    assert.match(network.calls[0].messages[0].content[1].image_url.url, /^data:image\/jpeg;base64,/, 'a JPEG of the clip area is what the model reads');

    vision = null;
    records.set('u', bookmark('u', 'blank.pdf', { x: 0, y: 0, width: 300, height: 100 }));
    await service.enqueueBookmark(records.get('u'));
    assert.equal((await settle('u')).status, 'unavailable');

    vision = visionServer;
    network = visionFetch({ status: 500 });
    records.set('f', bookmark('f', 'blank.pdf', { x: 0, y: 0, width: 300, height: 100 }));
    await service.enqueueBookmark(records.get('f'));
    const failed = await settle('f');
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /500/);

    records.set('gone', bookmark('gone', 'deleted.pdf', { x: 0, y: 0, width: 1, height: 1 }));
    assert.equal(await service.enqueueBookmark(records.get('gone')), false, 'a clip whose PDF is gone is not queued');

    // A restart leaves clips pending; the next plan re-queues them.
    records.get('u').ocr = { status: 'pending', text: null, source: null, error: null, updatedAt: null };
    const plan = await service.definition.plan();
    assert.deepEqual(plan.map((task) => task.key), ['bookmark:u']);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('bookmark and OCR routes: create queues OCR, retry, page endpoint validation', async () => {
  const enqueued = [];
  const ocr = { enqueueBookmark: async (record) => { enqueued.push(record.id); return record.filename !== 'remote.pdf'; } };
  const record = { id: '11111111-1111-4111-8111-111111111111', folder: 'A', filename: 'book.pdf', pageIndex: 0, rect: { x: 1, y: 1, width: 5, height: 5 } };
  const store = {
    createBookmark: async () => record,
    getBookmark: async (id) => (id === record.id ? record : null),
    setBookmarkOcr: async () => true,
  };
  let scans = 0;
  const result = (pageIndex, cached) => ({ text: 'T', source: 'text-layer', cached, pageIndex, pageCount: 5, durationMs: 1 });
  const starts = [];
  const page = {
    hasVisionServer: async () => true,
    scan: { startMissing: async (...args) => { starts.push(args); return { id: 'priority' }; } },
    getCachedPage: async (folder, filename, pageIndex) => pageIndex === 4 ? result(pageIndex, true) : null,
    loadPageTextLayer: async (folder, filename, pageIndex, lock) => lock(async () => pageIndex === 4 ? result(pageIndex, false) : null),
    recognizePage: async (folder, filename, pageIndex) => {
      if (filename === 'missing.pdf') throw Object.assign(new Error('File not found.'), { status: 404 });
      scans += 1;
      return result(pageIndex, false);
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/bookmarks', createBookmarksRouter(store, ocr));
  app.use('/api/ocr', createOcrRouter(page, {
    ready: async () => undefined,
    write: async (_book, revision, work) => {
      if (revision === 'stale') throw Object.assign(new Error('The PDF changed.'), { status: 409 });
      return work();
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body, revision) => fetch(`${origin}${url}`, { method: 'POST', headers: {
    'Content-Type': 'application/json', ...(revision && { [PDF_PAGE_REVISION_HEADER]: revision }),
  }, body: JSON.stringify(body) });
  try {
    const created = await post('/api/bookmarks/A/book.pdf', { pageIndex: 0, rect: { x: 1, y: 1, width: 5, height: 5 }, borderColor: '#ff0000', imageMimeType: 'image/png', imageBase64: 'iVBORw0KGgo=' });
    assert.equal(created.status, 201);
    assert.equal((await created.json()).ocr.status, 'pending');
    assert.deepEqual(enqueued, [record.id]);

    assert.equal((await post(`/api/bookmarks/${record.id}/ocr`, {})).status, 202);
    assert.equal((await post('/api/bookmarks/22222222-2222-4222-8222-222222222222/ocr', {})).status, 404);

    const get = (pageIndex, revision) => fetch(`${origin}/api/ocr/page?folder=A&filename=book.pdf&pageIndex=${pageIndex}`,
      revision ? { headers: { [PDF_PAGE_REVISION_HEADER]: revision } } : undefined);
    const config = await fetch(origin + '/api/ocr/scan/config');
    assert.deepEqual(await config.json(), { configured: true });
    assert.equal(config.headers.get('cache-control'), 'no-store');
    const full = { folder: 'A', filename: 'book.pdf', startPage: 1, priorityPage: 4 };
    for (const change of [{ startPage: 2 }, { priorityPage: 0 }, { priorityPage: 2.5 }]) {
      assert.equal((await post('/api/ocr/scan', { ...full, ...change })).status, 400);
    }
    const scheduled = await post('/api/ocr/scan', full, 'current');
    assert.equal(scheduled.status, 202);
    assert.deepEqual(starts, [['A', 'book.pdf', 4]]);
    const cachedResponse = await get(4);
    assert.equal(cachedResponse.status, 200);
    assert.deepEqual(await cachedResponse.json(), result(4, true));
    assert.equal(cachedResponse.headers.get('cache-control'), 'no-store');
    assert.equal((await get(1)).status, 204);
    assert.equal((await get(4, 'current')).status, 200);
    assert.equal((await get(4, 'stale')).status, 409);
    assert.equal((await get('')).status, 400);
    assert.equal((await get('1.5')).status, 400);
    assert.equal(scans, 0, 'GET never starts recognition');
    const importPage = (pageIndex, revision) => post('/api/ocr/page/text-layer', { folder: 'A', filename: 'book.pdf', pageIndex }, revision);
    const original = await importPage(4, 'current');
    assert.equal(original.status, 200);
    assert.deepEqual(await original.json(), result(4, false));
    assert.equal((await importPage(1)).status, 204);
    assert.equal((await importPage(4, 'stale')).status, 409);
    assert.equal(scans, 0, 'the text layer route never starts recognition');
    const ok = await post('/api/ocr/page', { folder: 'A', filename: 'book.pdf', pageIndex: 4 });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).pageIndex, 4);
    assert.equal((await post('/api/ocr/page', { folder: 'A', filename: 'book.pdf', pageIndex: -1 })).status, 400);
    assert.equal((await post('/api/ocr/page', { folder: 'A', filename: 'book.pdf', pageIndex: 1.5 })).status, 400);
    assert.equal((await post('/api/ocr/page', { folder: 'A', filename: 'missing.pdf', pageIndex: 0 })).status, 404);
  } finally {
    server.close();
  }
});

test('text-layer quality: digital and clean hidden layers are kept, a garbled hidden layer is not', async () => {
  const { garbleSignals, isUntrustedTextLayer, HIDDEN_LAYER_GARBLE_LIMIT } = await import('../dist/server/ocr/textLayerQuality.js');
  assert.equal(HIDDEN_LAYER_GARBLE_LIMIT, 1);
  // Typical hidden-OCR damage, written for this test.
  const garbled = '형식 지정자는 pr i ntf 함수에서 왔댜 캐노니컬 Ca non i c al 원주율 亢 사용，';
  const signals = garbleSignals(garbled);
  assert.equal(signals.spacedLatin, 8, 'pr i ntf (3) + Ca non i c al (5)');
  assert.equal(signals.han, 1);
  assert.equal(signals.dya, 1);
  assert.equal(signals.odd, 1);
  assert.ok(signals.per100 >= 1);
  assert.equal(isUntrustedTextLayer('hidden', garbled), true);
  assert.equal(isUntrustedTextLayer('visible', garbled), false, 'a digital layer is always trusted');
  const clean = '이 함수는 printf 형식을 따른다. 클린 코드와 Git for Teams 같은 책을 읽는다.';
  assert.equal(garbleSignals(clean).per100, 0);
  assert.equal(isUntrustedTextLayer('hidden', clean), false);
  assert.equal(isUntrustedTextLayer('none', ''), false);
});

test('a garbled hidden OCR layer goes to the vision model on a fresh rendering; without one the layer is kept', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-ocr-hidden-'));
  try {
    const garbledPdf = path.join(base, 'garbled.pdf');
    const cleanPdf = path.join(base, 'clean.pdf');
    const visiblePdf = path.join(base, 'visible.pdf');
    await fs.writeFile(garbledPdf, buildPdf({ label: 'pr i ntf Ca non i c al', hiddenText: true }));
    await fs.writeFile(cleanPdf, buildPdf({ label: 'PDFit clean text', hiddenText: true }));
    await fs.writeFile(visiblePdf, buildPdf({ label: 'pr i ntf Ca non i c al' }));

    const hidden = await pageTextTask.run({ sourcePath: garbledPdf, pageIndex: 0, rect: { x: 0, y: 160, width: 300, height: 60 }, render: { width: 1600, quality: 80 } });
    assert.equal(hidden.textLayer, 'hidden');
    assert.equal(hidden.untrusted, true);
    assert.ok(hidden.image, 'an untrusted area is rendered');
    assert.equal(hidden.image.width, 1200, '300 pt wide area at the 4x cap');
    const cleanResult = await pageTextTask.run({ sourcePath: cleanPdf, pageIndex: 0, render: { width: 400, quality: 80 } });
    assert.deepEqual([cleanResult.textLayer, cleanResult.untrusted, cleanResult.image], ['hidden', false, undefined]);
    const visible = await pageTextTask.run({ sourcePath: visiblePdf, pageIndex: 0, render: { width: 400, quality: 80 } });
    assert.deepEqual([visible.textLayer, visible.untrusted, visible.image], ['visible', false, undefined], 'digital text is trusted even when it looks odd');

    const files = { 'garbled.pdf': garbledPdf, 'clean.pdf': cleanPdf };
    const records = new Map();
    const store = {
      listBookmarksWithOcrStatus: async () => [],
      getBookmark: async (id) => records.get(id) ?? null,
      setBookmarkOcr: async (id, ocr) => { records.get(id).ocr = ocr; return true; },
      imagePath: () => { throw new Error('the screen capture must not be read when a rendering exists'); },
    };
    let network = visionFetch({ answer: 'printf canonical' });
    let vision = visionServer;
    let service;
    const scheduler = inlineScheduler(() => service);
    service = createOcrService({
      resolveSourcePath: async (_folder, filename) => files[filename] ?? null,
      sourceStamps: async () => ({ cacheStamp: '1-1', stamp: '1-1' }),
      submit: scheduler.submit,
      resolveVisionServer: async () => vision,
      cacheRoot: path.join(base, 'ocr'),
      bookmarks: store,
      request: (...args) => network.request(...args),
    });
    const settle = async (id) => { for (let i = 0; i < 300 && records.get(id).ocr?.status === 'pending'; i += 1) await new Promise((resolve) => setTimeout(resolve, 10)); return records.get(id).ocr; };
    const clip = (id, filename) => ({ id, folder: 'A', filename, pageIndex: 0, rect: { x: 0, y: 160, width: 300, height: 60 } });

    records.set('g', clip('g', 'garbled.pdf'));
    await service.enqueueBookmark(records.get('g'));
    assert.deepEqual(await settle('g'), { status: 'done', text: 'printf canonical', source: 'vision', error: null });
    const sent = Buffer.from(network.calls[0].messages[0].content[1].image_url.url.split(',')[1], 'base64');
    assert.deepEqual([...sent.subarray(0, 3)], [0xff, 0xd8, 0xff], 'the rendered clip area is sent');
    assert.equal(scheduler.submitted[0].payload.render.width, 1600, 'clips ask for a 1600 px rendering');

    records.set('c', clip('c', 'clean.pdf'));
    network = visionFetch();
    await service.enqueueBookmark(records.get('c'));
    assert.deepEqual(await settle('c'), { status: 'done', text: 'PDFit clean text', source: 'text-layer', error: null });
    assert.equal(network.calls.length, 0, 'a clean hidden layer needs no vision call');

    vision = null;
    records.set('n', clip('n', 'garbled.pdf'));
    await service.enqueueBookmark(records.get('n'));
    assert.deepEqual(await settle('n'), { status: 'done', text: 'pr i ntf Ca non i c al', source: 'text-layer', error: null }, 'without a vision server the garbled layer is still returned');

    vision = visionServer;
    network = visionFetch({ answer: 'printf canonical' });
    assert.equal(await service.loadPageTextLayer('A', 'garbled.pdf', 0), null);
    const page = await service.recognizePage('A', 'garbled.pdf', 0);
    assert.deepEqual([page.source, page.text], ['vision', 'printf canonical']);
    await fs.stat(path.join(base, 'ocr', pageOcrCacheName('A', 'garbled.pdf', 'v2-1-1', 0)));
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('text-layer response distinguishes a volume cooldown from a missing book', async t => {
  const service = { async loadPageTextLayer() { throw new LibraryOfflineError(undefined, 'cooldown'); } };
  const app = express().use(express.json()).use('/api/ocr', createOcrRouter(service));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/ocr/page/text-layer', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder: 'A', filename: 'book.pdf', pageIndex: 17 }),
  });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('Retry-After'), String(LIBRARY_VOLUME_COOLDOWN_MS / 1000));
  assert.equal((await response.json()).code, 'LIBRARY_OFFLINE');
});

test('scan all dispatches the popup page first, skipping saved pages on both sides', async () => {
  const calls = [];
  const scan = createOcrScan({
    resolveDocument: async () => ({ stamp: '1-1' }),
    prepare: async () => 7, concurrency: async () => 4, log() {},
    assertCurrent: async () => {},
    listIndexedPages: async (_, index) => index === undefined ? [0, 4] : [],
    listBlankPages: async () => [5],
    recognizePage: async (_, index) => { calls.push(index + 1); },
  });
  const job = scan.startMissing('A', 'a.pdf', 4);
  const result = await scan.waitForJob('A', 'a.pdf', job.id);
  assert.equal(result.status, 'completed');
  assert.deepEqual(calls, [4, 2, 3, 7]);
});

for (const configured of [true, false]) {
  test('popup tries the text layer before offering OCR, configured=' + configured, async t => {
    const calls = [];
    t.after(pageOcrModel.close);
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      calls.push(url.split('?')[0]);
      if (url.endsWith('/config')) return Response.json({ configured });
      if (!options.body || JSON.parse(options.body).pageIndex === 1) return new Response(null, { status: 204 });
      return Response.json({ text: 'Parsed.', revision: testRevision('parsed'), pageIndex: 0, source: 'text-layer',
        cached: false, durationMs: 1, pageCount: 2 });
    });
    pageOcrModel.open('A', 'a.pdf', 1, 2);
    await settle();
    assert.equal(pageOcrModel.state.result.text, 'Parsed.');
    pageOcrModel.move(1);
    await settle();
    assert.deepEqual(pageOcrModel.state, { status: 'unscanned', configured });
    assert.deepEqual(calls, ['/api/ocr/page', '/api/ocr/page/text-layer', '/api/ocr/page', '/api/ocr/page/text-layer', '/api/ocr/scan/config']);
  });
}
