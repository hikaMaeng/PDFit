import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { OcrScanError } from '../dist/server/ocr/ocrScan.js';
import { createOcrService, pageOcrCacheName } from '../dist/server/ocr/ocrService.js';
import { createBatchPrepare } from '../dist/server/study-comic/batchPrepare.js';

const book = { folder: 'Books', filename: 'Test.pdf' };
const entries = [{ key: '0', title: 'Chapter 1', depth: 0, page: 2 }];

function fixture() {
  const state = { total: 5, job: null, pages: [], blankPages: [], stored: null, text: new Map(), outline: { status: 'ok', entries }, coverageReads: 0 };
  const starts = [];
  const saves = [];
  const reads = [];
  const job = (status, fields = {}) => ({ id: `existing-${starts.length}`, status, startPage: 1,
    pageCount: state.total, activePages: [], processedPages: 0, ...fields });
  const ocr = {
    scan: {
      get: () => state.job,
      start: (folder, filename, first) => {
        assert.deepEqual({ folder, filename }, book);
        starts.push(first);
        return state.job = job('running', { startPage: first });
      },
    },
    pdfPageCount: async () => state.total,
    listScanPages: async () => { state.coverageReads++; return { pages: state.pages, blankPages: state.blankPages }; },
    getCachedPage: async (_folder, _filename, index) => {
      reads.push(index);
      const text = state.text.get(index);
      return text === undefined ? null : { text };
    },
    readPdfOutline: async () => state.outline,
  };
  const metadata = {
    getBookOutline: async () => state.stored,
    initializeBookOutline: async (folder, filename, candidate) => {
      assert.deepEqual({ folder, filename }, book);
      saves.push(candidate);
      if (state.stored !== null) return false;
      state.stored = candidate;
      return true;
    },
    setBookOutline: () => assert.fail('Batch preparation cannot replace a stored outline'),
  };
  return { state, starts, saves, reads, job, ocr, metadata, prepare: createBatchPrepare(ocr, metadata) };
}

it('unions current saved and blank pages without counting duplicate or out-of-range indexes', async () => {
  const { state, prepare, starts } = fixture();
  state.pages = [0, 0, 3, 4, 5, -1];
  state.blankPages = [1, 1, 3];
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 4, total: 5 });
  assert.deepEqual(starts, [3]);
  state.blankPages.push(2);
  state.job.status = 'completed';
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'done', done: 5, total: 5 });
  assert.deepEqual(starts, [3]);
});

it('polls active progress without repeatedly listing text and blank results and verifies all pages once work ends', async () => {
  const { state, prepare, job } = fixture();
  state.pages = [0];
  state.job = job('running', { pageCount: null });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting' });
  assert.equal(state.coverageReads, 0);
  state.job.pageCount = 5;
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 1, total: 5 });
  state.job.processedPages = 3;
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 3, total: 5 });
  assert.equal(state.coverageReads, 1);
  state.job.status = 'completed';
  state.job.processedPages = 5;
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'failed', done: 1, total: 5, detail: 'ocr-missing-pages:page=2' });
  assert.equal(state.coverageReads, 2);
});

it('includes new OCR results immediately even when the saved pages are later in the book', async () => {
  const { state, prepare, job } = fixture();
  state.total = 264;
  state.pages = Array.from({ length: 216 }, (_, index) => index + 48);
  state.job = job('running', { scanQueue: { nextPage: 1, retryPages: [] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 216, total: 264 });
  Object.assign(state.job, { processedPages: 4, activePages: [2, 5], scanQueue: { nextPage: 8, retryPages: [7] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 220, total: 264 });
  // Page 7 exhausted its retries without advancing the processed count.
  state.job.scanQueue.retryPages = [];
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 220, total: 264 });
  Object.assign(state.job, { processedPages: 5, activePages: [2, 8], scanQueue: { nextPage: 10, retryPages: [5] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 220, total: 264 });
  assert.equal(state.coverageReads, 1);
  state.pages.push(0, 2);
  state.job.status = 'completed';
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'failed', done: 218, total: 264, detail: 'ocr-missing-pages:page=2' });
  state.job = job('running', { id: 'resumed', startPage: 2, scanQueue: { nextPage: 2, retryPages: [] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 218, total: 264 });
  assert.equal(state.coverageReads, 3);
});

it('unions a late join and a partial scan with saved blank pages and pending retries', async () => {
  const { state, prepare, job } = fixture();
  state.total = 14;
  state.pages = [12, 5, 0];
  state.blankPages = [10, 8, 5];
  state.job = job('running', { startPage: 5, endPage: 11, processedPages: 2, activePages: [7],
    scanQueue: { nextPage: 9, retryPages: [8] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 6, total: 14 });
  Object.assign(state.job, { processedPages: 4, activePages: [7], scanQueue: { nextPage: null, retryPages: [8, 11] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 7, total: 14 });
  state.job.endPage = 12;
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 5, total: 14 });
  state.job.endPage = 11;
  assert.equal(state.coverageReads, 1);
  state.job.status = 'completed';
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'failed', done: 5, total: 14, detail: 'ocr-missing-pages:page=5' });
  assert.equal(state.coverageReads, 2);
});

it('takes a new base after interruption and counts concurrent retries only once per page', async () => {
  const { state, prepare, job } = fixture();
  state.total = 8;
  state.pages = [0, 4];
  state.job = job('running', { activePages: [2, 3], processedPages: 1, scanQueue: { nextPage: 4, retryPages: [] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 2, total: 8 });
  state.job.status = 'cancelled';
  state.pages.push(7);
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'failed', done: 3, total: 8, detail: 'ocr-cancelled:page=2' });
  state.job = job('running', { id: 'resumed', startPage: 4, activePages: [5, 6], processedPages: 2,
    scanQueue: { nextPage: null, retryPages: [6, 7, 7] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 4, total: 8 });
  Object.assign(state.job, { activePages: [6, 7], processedPages: 3, scanQueue: { nextPage: null, retryPages: [] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 4, total: 8 });
  Object.assign(state.job, { activePages: [7], processedPages: 4 });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 5, total: 8 });
  assert.equal(state.coverageReads, 3);
});

it('falls back to conservative progress when a scan snapshot lacks a reliable set of completed pages', async () => {
  const { state, prepare, job, ocr } = fixture();
  state.pages = [0];
  ocr.loadPageTextLayer = () => assert.fail('A malformed or idle snapshot cannot start a precheck');
  state.job = job('running', { scanQueue: { nextPage: 1, retryPages: [] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 1, total: 5 });
  for (const partial of [
    { scanQueue: undefined },
    { activePages: undefined, scanQueue: { nextPage: 4, retryPages: [] } },
    { scanQueue: { nextPage: 4 } },
    { scanQueue: { nextPage: 6, retryPages: [] } },
    { scanQueue: { nextPage: 4, retryPages: [4] } },
    // With three dispatched pages, the unseen third page could be the one that exhausted its retries.
    { scanQueue: { nextPage: 4, retryPages: [] } },
  ]) {
    state.job = job('running', { processedPages: 2, ...partial });
    assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 2, total: 5 });
  }
  state.job = job('running', { processedPages: NaN, scanQueue: { nextPage: null, retryPages: [] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 1, total: 5 });
  assert.equal(state.coverageReads, 1);
});

it('counts a large dispatched range using sparse saved pages and the active queue snapshot', async () => {
  const { state, prepare, job } = fixture();
  state.total = 10_000_000;
  state.pages = [0, 3, state.total - 1];
  state.job = job('running', { processedPages: state.total - 3, activePages: [1, 2],
    scanQueue: { nextPage: null, retryPages: [3] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: state.total - 2, total: state.total });
  assert.equal(state.coverageReads, 1);
});

it('prechecks at most one nonqueued page ahead only during vision work and leaves OCR progress to the scanner', async t => {
  const { state, prepare, job, ocr } = fixture();
  const prechecks = [];
  const logs = t.mock.method(console, 'log', () => {});
  let finish;
  let fail;
  ocr.loadPageTextLayer = (_folder, _filename, index) => {
    prechecks.push(index + 1);
    return new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  };
  state.total = 40;
  state.pages = [7];
  state.job = job('running', { activePages: [1, 2, 7], modelPages: { 1: 'running', 2: 'queued' },
    scanQueue: { nextPage: 5, retryPages: [9] } });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 1, total: 40 });
  assert.deepEqual(prechecks, []);
  state.job.modelPages[2] = 'running';
  await prepare(book, 'ocr');
  assert.deepEqual(prechecks, [10]);
  await prepare(book, 'ocr');
  assert.deepEqual(prechecks, [10]);
  state.pages.push(9);
  finish({ source: 'text-layer', cached: false });
  await new Promise(setImmediate);
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 1, total: 40 });
  assert.deepEqual(prechecks, [10, 11]);
  fail(new Error('do-not-log-this-error'));
  await new Promise(setImmediate);
  state.job.status = 'cancelling';
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 1, total: 40 });
  assert.deepEqual(prechecks, [10, 11]);
  assert.equal(state.coverageReads, 1);
  const reports = logs.mock.calls.map(({ arguments: [, result] }) => JSON.parse(result));
  assert.deepEqual(reports.map(({ page, outcome }) => [page, outcome]), [[10, 'saved'], [11, 'failed']]);
  assert.ok(reports.every(report => Object.keys(report).join() === 'jobId,page,outcome,elapsedMs' && report.jobId === state.job.id));
});

it('stops probing a book after three misses across scan retries and limits the cumulative work on successful probes', async t => {
  t.mock.method(console, 'log', () => {});
  const { state, prepare, job, ocr } = fixture();
  const prechecks = [];
  state.total = 400;
  const running = fields => job('running', { activePages: [1, 2], modelPages: { 1: 'running', 2: 'running' },
    scanQueue: { nextPage: 3, retryPages: [] }, ...fields });
  ocr.loadPageTextLayer = async (_folder, _filename, index) => { prechecks.push(index + 1); return null; };
  state.job = running();
  for (let i = 0; i < 5; i++) await prepare(book, 'ocr');
  state.job = running({ id: 'retry', scanQueue: { nextPage: 10, retryPages: [] } });
  await prepare(book, 'ocr');
  assert.deepEqual(prechecks, [5, 6, 7]);

  const successful = fixture();
  successful.state.total = 400;
  successful.state.job = running();
  const all = [];
  successful.ocr.loadPageTextLayer = async (_folder, _filename, index) => {
    all.push(index + 1);
    return { source: 'text-layer', cached: false };
  };
  for (let i = 0; i < 36; i++) {
    successful.state.job.scanQueue.nextPage = 5 + i * 3;
    await successful.prepare(book, 'ocr');
  }
  assert.equal(all.length, 32);
  assert.equal(new Set(all).size, 32);
});

it('waits for existing work, reports one failure per aborted job, and starts from the first missing page on a retry', async () => {
  const { state, prepare, starts, job } = fixture();
  state.pages = [0, 3];
  state.job = job('running');
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 2, total: 5 });
  assert.deepEqual(starts, []);
  state.job = job('failed', { failure: 'unavailable', failedPage: 2 });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'failed', done: 2, total: 5, detail: 'ocr-unavailable:page=2' });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 2, total: 5 });
  assert.deepEqual(starts, [2]);
  state.job = job('completed', { startPage: 2, processedPages: 4 });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'failed', done: 2, total: 5, detail: 'ocr-missing-pages:page=2' });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 2, total: 5 });
  assert.deepEqual(starts, [2, 2]);
});

it('continues a fully saved manual range and never counts a missing OCR dispatcher as ready', async () => {
  const { state, prepare, starts, job, ocr } = fixture();
  state.blankPages = [1, 2];
  state.job = job('completed', { startPage: 2, endPage: 3 });
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'waiting', done: 2, total: 5 });
  assert.deepEqual(starts, [1]);
  ocr.scan = undefined;
  assert.deepEqual(await prepare(book, 'ocr'), { state: 'failed', done: 2, total: 5, detail: 'ocr-scan-unavailable' });
});

it('keeps existing outlines and their deletion markers without asking a reader to replace them', async () => {
  const { state, prepare, saves, ocr } = fixture();
  ocr.readPdfOutline = () => assert.fail('Existing outline is not reread');
  state.stored = entries;
  assert.deepEqual(await prepare(book, 'outline'), { state: 'done', done: 1, total: 1 });
  state.stored = [];
  assert.deepEqual(await prepare(book, 'outline'), { state: 'failed', detail: 'outline-deleted' });
  state.stored = [{ ...entries[0], page: 7 }];
  assert.deepEqual(await prepare(book, 'outline'), { state: 'failed', detail: 'outline-unusable' });
  assert.deepEqual(saves, []);
});

it('initializes a missing outline once with a complete linked PDF result', async () => {
  const { prepare, saves, reads } = fixture();
  assert.deepEqual(await prepare(book, 'outline'), { state: 'done', done: 1, total: 1 });
  assert.deepEqual(await prepare(book, 'outline'), { state: 'done', done: 1, total: 1 });
  assert.deepEqual(saves, [entries]);
  assert.deepEqual(reads, []);
});

it('falls back to source-linked headings in cached OCR and cannot publish an unlinked or interrupted result', async () => {
  const { state, prepare, saves, reads } = fixture();
  state.outline = { status: 'ok', interrupted: true, entries };
  assert.deepEqual(await prepare(book, 'outline'), { state: 'failed', detail: 'outline-interrupted' });
  assert.deepEqual(saves, []);
  state.outline = { status: 'ok', entries: [{ ...entries[0], page: 7 }] };
  assert.deepEqual(await prepare(book, 'outline'), { state: 'failed', detail: 'outline-no-linked-entries' });
  assert.deepEqual(saves, []);
  state.pages = [1, 2];
  state.text.set(1, 'Chapter 1 First chapter\nBody paragraph.');
  state.text.set(2, '1.1 A section\nBody paragraph.');
  assert.deepEqual(await prepare(book, 'outline'), { state: 'done', done: 2, total: 2 });
  assert.deepEqual(saves[0].map(({ page }) => page), [2, 3]);
  assert.deepEqual(reads, [1, 2]);
});

it('rechecks saved user changes before initialization and honors a deletion that wins the insert race', async () => {
  const userOutline = [{ ...entries[0], title: 'A user-edited heading', page: 3 }];
  const before = fixture();
  before.ocr.readPdfOutline = async () => {
    before.state.stored = userOutline;
    return before.state.outline;
  };
  assert.deepEqual(await before.prepare(book, 'outline'), { state: 'done', done: 1, total: 1 });
  assert.deepEqual(before.saves, []);
  assert.deepEqual(before.state.stored, userOutline);

  const during = fixture();
  during.metadata.initializeBookOutline = async () => { during.state.stored = []; return false; };
  assert.deepEqual(await during.prepare(book, 'outline'), { state: 'failed', detail: 'outline-deleted' });
  assert.deepEqual(during.state.stored, []);
});

it('uses 32-page chunks and checks the same PDF revision in the save lock', async () => {
  const { state, prepare, saves, ocr, metadata } = fixture();
  state.total = 70;
  state.pages = Array.from({ length: 70 }, (_, i) => i);
  state.outline = { status: 'failed', reason: 'empty' };
  state.text.set(1, 'Chapter 1 First chapter');
  state.text.set(62, 'Chapter 2 Second chapter');
  let saveLocked = false;
  const requests = [];
  const revision = 'source-1';
  const initialize = metadata.initializeBookOutline;
  metadata.initializeBookOutline = async (...args) => {
    assert.equal(saveLocked, true);
    return initialize(...args);
  };
  ocr.withPageEdit = async fn => { saveLocked = true; try { return await fn(); } finally { saveLocked = false; } };
  ocr.getCachedPage = () => assert.fail('The single-page reader should not be used');
  ocr.getCachedPages = async (_folder, _filename, indices, expected) => {
    assert.equal(expected, requests.length ? revision : undefined);
    if (requests.length && !indices.length) assert.equal(saveLocked, true);
    requests.push(indices);
    return { sourceRevision: revision, pages: indices.map(page => ({ text: state.text.get(page) ?? '' })) };
  };
  assert.deepEqual(await prepare(book, 'outline'), { state: 'done', done: 2, total: 2 });
  assert.deepEqual(requests.map(indices => indices.length), [0, 32, 32, 6, 0]);
  assert.deepEqual(requests.flat(), state.pages);
  assert.deepEqual(saves[0].map(({ page }) => page), [2, 63]);
});

it('does not initialize an outline if the PDF changes between chunks or before the final save', async () => {
  for (const changedAt of ['chunk', 'save']) {
    const { state, prepare, saves, ocr } = fixture();
    state.total = 40;
    state.pages = Array.from({ length: 40 }, (_, i) => i);
    state.outline = { status: 'failed', reason: 'empty' };
    ocr.getCachedPages = async (_folder, _filename, indices, expected) => {
      if (expected && (changedAt === 'chunk' ? indices[0] === 32 : !indices.length)) throw new OcrScanError('source-changed', 'Changed PDF');
      return { sourceRevision: 'initial', pages: indices.map(index => ({ text: index === 1 ? 'Chapter 1 First chapter' : '' })) };
    };
    assert.deepEqual(await prepare(book, 'outline'), { state: 'failed', detail: 'outline-source-changed' });
    assert.deepEqual(saves, []);
  }
});

it('reads cache and index results under one source check pair and rejects stale or changed chunks without writes', async () => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-cached-pages-'));
  const cache = path.join(cacheRoot, pageOcrCacheName(book.folder, book.filename, 'v2-1-10', 0));
  try {
    await fs.writeFile(cache, JSON.stringify({ text: 'Edited', source: 'vision', pageIndex: 0, pageCount: 4, edited: true, metadataStamp: '1-10' }));
    let stamp = '1-10';
    let resolutions = 0;
    let checks = 0;
    let replaceDuringRead = false;
    const indexReads = [];
    const service = createOcrService({ cacheRoot,
      resolveSourcePath: async () => { resolutions++; return '/local/test.pdf'; },
      sourceStamps: async () => { checks++; return { stamp, cacheStamp: stamp }; },
      submit: () => assert.fail('Cached reads cannot start OCR'),
      pageSearchIndex: {
        listBooks: async () => [book],
        save: () => assert.fail('Cached reads cannot write a page'),
        readPage: async (_folder, _filename, source, index) => {
          indexReads.push([source, index]);
          if (replaceDuringRead) stamp = '2-10';
          return [null, 'Indexed', '', null][index];
        },
      },
    });
    const { sourceRevision, pages } = await service.getCachedPages(book.folder, book.filename, [0, 1, 2, 3]);
    assert.deepEqual([resolutions, checks], [1, 2]);
    assert.deepEqual(indexReads, [['1-10', 1], ['1-10', 2], ['1-10', 3]]);
    assert.deepEqual(pages.map(page => page && [page.text, page.source, page.edited, page.cached]),
      [['Edited', 'vision', true, true], ['Indexed', 'ocr-search-index', undefined, true], ['', 'ocr-search-index', undefined, true], null]);
    const oldSingle = await service.getCachedPage(book.folder, book.filename, 0);
    assert.equal(oldSingle.revision, pages[0].revision);
    await assert.rejects(service.getCachedPages(book.folder, book.filename, Array(33).fill(0)), RangeError);
    replaceDuringRead = true;
    await assert.rejects(service.getCachedPages(book.folder, book.filename, [1], sourceRevision), { reason: 'source-changed', status: 409 });
    replaceDuringRead = false;
    const atChange = indexReads.length;
    await assert.rejects(service.getCachedPages(book.folder, book.filename, [1], sourceRevision), { reason: 'source-changed', status: 409 });
    assert.equal(indexReads.length, atChange);
  } finally {
    await fs.unlink(cache).catch(() => undefined);
    await fs.rmdir(cacheRoot);
  }
});
