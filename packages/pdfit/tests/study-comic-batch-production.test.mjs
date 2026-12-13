import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { createBatchComics } from '../dist/server/study-comic/batchComics.js';
import { ComicSourceOcrFailure } from '../dist/server/study-comic/source.js';

const book = { folder: 'books', filename: 'Example.pdf', key: '0' };
const input = { setId: '10000000-0000-4000-8000-000000000001', language: 'ko' };
const jobId = '20000000-0000-4000-8000-000000000001';
const childId = '20000000-0000-4000-8000-000000000002';
const revision = '30000000-0000-4000-8000-000000000001';
const section = { key: '0', title: 'Cups', first: 1, last: 1 };
const url = 'http://comicai.test';

function fixture() {
  const entries = [{ key: '0', page: 1, depth: 0, title: 'Cups' }];
  const pages = [{ page: 1, text: 'An unsupported cup falls.' }];
  const calls = { reads: 0, snapshots: 0, starts: [], retries: [], ocr: [], savedPages: [] };
  const state = { entries, stored: null, link: null, remote: null, connect: true, submitStatus: null, missing: null, cached: null, page: null };
  const store = {
    get: async () => state.stored,
    jobs: { guard: async (_book, work) => work({}), latest: async () => null },
    comicAiLinks: {
      latest: async () => state.link,
      add: async link => (state.link = { ...link, imported: false }),
      imported: async () => { state.link.imported = true; },
    },
    save: async (_link, _revision, source, draft, publication) => {
      state.stored = { revision, source, draft, published: publication.storyboard };
      return revision;
    },
    saveAssembledPage: async (_book, page) => { calls.savedPages.push(page); },
  };
  const request = async (address, init) => {
    if (!state.connect) throw new Error('https://internal.test/?token=secret');
    const path = new URL(address).pathname;
    if (path === '/v1/jobs' && init.method === 'POST') {
      calls.starts.push({ key: init.headers['Idempotency-Key'], body: JSON.parse(init.body) });
      if (state.submitStatus) return Response.json({ message: 'https://internal.test/?token=secret' }, { status: state.submitStatus });
      state.remote = { id: jobId, stage: 'objectives', status: 'queued', artifacts: {}, error: null };
      return Response.json({ id: jobId }, { status: 202 });
    }
    if (path.endsWith('/retry') && init.method === 'POST') {
      calls.retries.push({ path, key: init.headers['Idempotency-Key'], body: JSON.parse(init.body) });
      state.remote = { id: childId, stage: 'art', status: 'queued', artifacts: {}, error: null };
      return Response.json({ id: childId }, { status: 202 });
    }
    if (path.endsWith('/pages/1') && state.page) return new Response(state.page);
    calls.reads++;
    return state.remote ? Response.json(state.remote) : new Response(null, { status: 404 });
  };
  const options = { store, request, education: { comicAiUrl: async () => url, library: {
    snapshot: async () => ({ set: { name: 'Set', settings: { characters: [] }, references: [] }, episodes: [{ title: 'Episode' }] }),
  } } };
  const ocr = {
    pdfPageCount: async () => 8,
    getCachedPage: async () => state.cached,
    recognizePage: async (folder, filename, pageIndex, _progress, _lock, refresh) => {
      calls.ocr.push({ folder, filename, pageIndex, refresh });
      state.missing = null;
      return { pageIndex, source: 'vision', text: 'Recognized text.' };
    },
  };
  const source = {
    snapshot: async () => {
      calls.snapshots++;
      if (state.missing) throw new ComicSourceOcrFailure(state.missing);
      return { section, pages, hash: 'source-hash' };
    },
    context: async () => ({ pages, preface: [], outline: state.entries }),
  };
  const newService = () => createBatchComics(options, source, ocr, { getBookOutline: async () => state.entries });
  return { service: newService(), newService, calls, state };
}

test('batch plan uses saved PDF destinations and excludes unavailable and duplicate keys', async () => {
  const { service, state } = fixture();
  state.entries = [
    ...state.entries,
    { key: '0.1', page: 2, depth: 1, title: 'Subsection' },
    { key: '1', page: 3, depth: 0, title: 'First duplicate' },
    { key: '1', page: 4, depth: 0, title: 'Second duplicate' },
    { key: 'chapter', page: 5, depth: 0, title: 'Invalid key' },
    { key: '2', page: 6, depth: 0, title: 'Before an unresolved destination' },
    { key: '3', page: null, depth: 0, title: 'Unresolved destination' },
  ];
  assert.deepEqual(await service.plan(book), [
    { key: '0', title: 'Cups', priority: 'overview' },
    { key: '0.1', title: 'Subsection', priority: 'body' },
  ]);
  assert.deepEqual(await service.run({ ...book, key: '1' }, input), { state: 'failed', detail: 'outline' });
  await assert.rejects(() => service.plan({ ...book, filename: 'not-a-pdf.txt' }), { code: 'outline' });
});

test('batch plan keeps every eligible row and ranks exact supplements and actual outline parents', async () => {
  const { service, state } = fixture();
  const titles = [
    { title: '지은이, 옮긴이 소개', depth: 0, page: 1, priority: 'supplement' },
    { title: '감사의 글', depth: 0, page: 2, priority: 'supplement' },
    { title: '트랜스포머 기초', depth: 0, page: 3, priority: 'overview' },
    { title: '토크나이저', depth: 1, page: 4, priority: 'body' },
    { title: 'Introduction to Transformers', depth: 1, page: 4, priority: 'body' },
    { title: '이 책에 대하여', depth: 0, page: 6, priority: 'supplement' },
    { title: 'Introduction', depth: 0, page: 7, priority: 'supplement' },
    { title: '찾아보기', depth: 0, page: 8, priority: 'supplement' },
  ];
  state.entries = titles.map(({ title, depth, page }, index) => ({ key: String(index), title, depth, page }));
  assert.deepEqual(await service.plan(book), titles.map(({ title, priority }, index) => ({ key: String(index), title, priority })));
});

test('batch uses formal source preparation and follows an existing job through temporary connection loss', async () => {
  const { service, calls, state } = fixture();
  state.missing = [2];
  assert.deepEqual(await service.run(book, input), { state: 'waiting', detail: 'ocr:2' });
  assert.deepEqual(calls.ocr, [{ folder: book.folder, filename: book.filename, pageIndex: 1, refresh: 'empty' }]);
  assert.equal(calls.starts.length, 0);
  assert.deepEqual(await service.run(book, input), { state: 'waiting', jobId, detail: 'objectives' });
  assert.equal(calls.starts[0].body.kind, 'production');
  assert.equal(calls.starts[0].body.through, 'assemble');
  assert.match(calls.starts[0].key, /^[a-f\d]{64}$/);
  state.remote.stage = 'review';
  state.remote.status = 'running';
  assert.deepEqual(await service.run(book, { ...input, jobId }), { state: 'waiting', jobId, detail: 'review' });
  state.connect = false;
  assert.deepEqual(await service.run(book, { ...input, jobId }), { state: 'waiting', jobId, detail: 'comicaiConnection' });
  state.connect = true;
  assert.equal(calls.snapshots, 2);
  assert.equal(calls.starts.length, 1);
  state.remote = null;
  assert.deepEqual(await service.run(book, { ...input, jobId }), { state: 'failed', jobId, detail: 'comicai:404' });
});

test('batch protects cancelled jobs, drafts, publications and saved OCR', async () => {
  const { service, calls, state } = fixture();
  state.cached = { edited: true, text: 'Manually verified heading' };
  state.missing = [1];
  assert.deepEqual(await service.run(book, input), { state: 'failed', detail: 'ocr:1' });
  assert.equal(calls.ocr.length, 0);
  state.stored = { source: 'manual', revision, published: null };
  assert.deepEqual(await service.run(book, { ...input, retry: true }), { state: 'failed', detail: 'manualDraft' });
  state.stored.published = { title: 'Previous edition' };
  assert.deepEqual(await service.run(book, input), { state: 'done' });
  assert.equal(calls.starts.length, 0);
  state.stored = null;
  state.missing = null;
  await service.run(book, input);
  state.remote.status = 'cancelled';
  assert.deepEqual(await service.run(book, { ...input, jobId, retry: true }), { state: 'failed', jobId, detail: 'cancelled' });
  assert.equal(calls.retries.length, 0);
});

test('overlapping calls and a fresh batch adapter keep one admitted job', async () => {
  const { service, newService, calls } = fixture();
  const first = service.run(book, input);
  assert.deepEqual(await service.run(book, input), { state: 'waiting' });
  assert.deepEqual(await first, { state: 'waiting', jobId, detail: 'objectives' });
  assert.deepEqual(await newService().run(book, input), { state: 'waiting', jobId, detail: 'objectives' });
  assert.equal(calls.starts.length, 1);
  assert.equal(calls.snapshots, 1);
});

test('batch treats permanent admission rejections as terminal and keeps temporary failures waiting', async () => {
  for (const status of [400, 401, 403, 404, 405, 410, 413, 415, 422]) {
    const { service, calls, state } = fixture();
    state.submitStatus = status;
    assert.deepEqual(await service.run(book, input), { state: 'failed', detail: `comicai:${status}` });
    assert.equal(calls.starts.length, 1);
    assert.equal(state.link, null);
  }
  for (const status of [408, 409, 429, 503]) {
    const { service, state } = fixture();
    state.submitStatus = status;
    assert.deepEqual(await service.run(book, input), { state: 'waiting', detail: status === 409 ? 'busy' : 'comicaiConnection' });
  }
});

test('batch retries an explicitly selected failed job and publishes only verified finished PNGs', async () => {
  const { service, calls, state } = fixture();
  await service.run(book, input);
  state.remote.stage = 'review';
  state.remote.status = 'failed';
  state.remote.error = { code: 'provider', message: 'request timed out at https://internal.test/?token=secret' };
  assert.deepEqual(await service.run(book, { ...input, jobId }), { state: 'failed', jobId, detail: 'review:image:timeout' });
  assert.equal(calls.retries.length, 0);
  assert.deepEqual(await service.run(book, { ...input, jobId, retry: true }), { state: 'waiting', jobId: childId });
  assert.deepEqual(calls.retries.map(({ path, body }) => ({ path, body })), [{ path: `/v1/jobs/${jobId}/retry`, body: {} }]);
  state.remote.status = 'succeeded';
  state.remote.stage = 'assemble';
  state.remote.artifacts.storyboard = { title: 'Cups', characters: [], background: '', panels: [
    { scene: 'A cup falls.', page: 1, lesson: 'Gravity.', cast: [], dialogue: [] },
  ] };
  assert.deepEqual(await service.run(book, { ...input, jobId: childId }), { state: 'failed', jobId: childId, detail: 'image' });
  assert.equal(state.stored, null);
  state.remote.artifacts.assemble = { pages: [{ page: 1, layoutId: 'single', width: 8, height: 8 }] };
  state.page = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ffffff' } }).png().toBuffer();
  assert.deepEqual(await service.run(book, { ...input, jobId: childId }), { state: 'done', jobId: childId });
  assert.deepEqual(calls.savedPages, [1]);
  assert.equal(state.stored.published.title, 'Cups');
});
