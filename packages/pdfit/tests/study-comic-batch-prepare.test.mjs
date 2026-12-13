import assert from 'node:assert/strict';
import { it } from 'node:test';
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
