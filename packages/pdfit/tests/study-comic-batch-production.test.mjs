import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import sharp from 'sharp';
import { createBatchComics } from '../dist/server/study-comic/batchComics.js';
import { createComicAiJobs } from '../dist/server/study-comic/comicAiJobs.js';
import { onStudyBatchHandoff } from '../dist/server/study-comic/batchStorage.js';
import { ComicSourceOcrFailure } from '../dist/server/study-comic/source.js';
import { createStudyComicStore } from '../dist/server/study-comic/store.js';

const book = { folder: 'books', filename: 'Example.pdf', key: '0' };
const input = { setId: '10000000-0000-4000-8000-000000000001', language: 'ko' };
const jobId = '20000000-0000-4000-8000-000000000001';
const childId = '20000000-0000-4000-8000-000000000002';
const revision = '30000000-0000-4000-8000-000000000001';
const previousRevision = '30000000-0000-4000-8000-000000000002';
const section = { key: '0', title: 'Cups', first: 1, last: 1 };
const url = 'http://comicai.test';
const storyboard = { title: 'Cups', characters: [], background: '', panels: [
  { scene: 'A cup falls.', page: 1, lesson: 'Gravity.', cast: [], dialogue: [] },
] };

function fixture() {
  const entries = [{ key: '0', page: 1, depth: 0, title: 'Cups' }];
  const pages = [{ page: 1, text: 'An unsupported cup falls.' }];
  const calls = { reads: 0, snapshots: 0, starts: [], retries: [], ocr: [], savedPages: [], batchLocks: 0, wake: 0 };
  const state = { entries, stored: null, link: null, remote: null, connect: true, submitStatus: null, missing: null, cached: null, page: null, batch: null };
  let guardTail = Promise.resolve();
  let guarded = false;
  let queueLocked = false;
  const connection = { query: async (sql, args) => {
    assert.equal(guarded, true);
    if (sql.startsWith('LOCK TABLE study_comic_batch')) { queueLocked = true; calls.batchLocks++; return; }
    assert.equal(queueLocked, true);
    if (sql.startsWith('SELECT body')) return { rows: state.batch ? [{ body: structuredClone(state.batch) }] : [] };
    assert.match(sql, /^INSERT INTO study_comic_batch\(/);
    assert.equal(state.link.id, childId);
    state.batch = JSON.parse(args[0]);
  } };
  const store = {
    get: async () => state.stored,
    batchPool: {},
    jobs: { guard: (_book, work) => {
      const run = guardTail.then(async () => {
        guarded = true;
        try { return await work(connection); }
        finally { guarded = queueLocked = false; }
      });
      guardTail = run.catch(() => {});
      return run;
    }, latest: async () => null },
    comicAiLinks: {
      latest: async () => state.link,
      add: async link => (state.link = { ...link, imported: false }),
      imported: async (_id, _connection, importedRevision) => {
        state.link.imported = true;
        state.link.publishedRevision = importedRevision;
      },
    },
    save: async (_link, _revision, source, draft, publication) => {
      state.stored = { revision, imageRevision: revision, source, draft, published: publication.storyboard };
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
  const manual = createComicAiJobs(store, options.education, undefined, request, undefined, undefined, { followManualBatchRetry: true });
  onStudyBatchHandoff(store.batchPool, () => { assert.equal(guarded, false); calls.wake++; });
  return { service: newService(), newService, manual, calls, state };
}

function failedBatch() {
  return { status: 'running', id: 'queue', books: [
    { ...book, stage: 'failed', sections: [{ key: book.key, state: 'failed', jobId, finishedAt: 42,
      retryStages: ['review'], retry: false, detail: 'review:image:reviewRejected', checkAfter: 80, connectionFailures: 2 }] },
    { folder: 'books', filename: 'Other.pdf', stage: 'comic', sections: [{ key: '0', state: 'waiting', jobId: 'other' }] },
  ] };
}

async function failedBatchFixture() {
  const fixtureState = fixture();
  const { service, state } = fixtureState;
  await service.run(book, input);
  Object.assign(state.remote, { stage: 'review', status: 'failed', error: { code: 'image', message: 'panel 1 did not pass review' },
    artifacts: { storyboard } });
  state.batch = failedBatch();
  return fixtureState;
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

test('episode jobs do not advertise the production editor for overlapping stages', async () => {
  const { service, state } = fixture();
  await service.run(book, input);
  state.link.kind = 'episode';
  Object.assign(state.remote, { stage: 'scenario', status: 'running' });
  assert.deepEqual(await service.run(book, { ...input, jobId }), { state: 'waiting', jobId, detail: 'script' });
});

test('batch reports a lesson rejection without exposing remote details or retrying', async () => {
  const { service, calls, state } = fixture();
  await service.run(book, input);
  Object.assign(state.remote, { stage: 'scenario', status: 'failed',
    error: { code: 'script', message: 'Script: Lesson review rejected: timeout https://internal.test/?token=secret' } });
  assert.deepEqual(await service.run(book, { ...input, jobId }), {
    state: 'failed', jobId, detail: 'scenario:script:lessonRejected',
  });
  assert.equal(calls.retries.length, 0);
  assert.deepEqual(await service.run(book, { ...input, jobId, retry: true }), { state: 'waiting', jobId: childId });
  assert.equal(calls.retries.length, 1);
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
  state.remote.artifacts.storyboard = storyboard;
  assert.deepEqual(await service.run(book, { ...input, jobId: childId }), { state: 'failed', jobId: childId, detail: 'image' });
  assert.equal(state.stored, null);
  state.remote.artifacts.assemble = { pages: [{ page: 1, layoutId: 'single', width: 8, height: 8 }] };
  state.page = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ffffff' } }).png().toBuffer();
  assert.deepEqual(await service.run(book, { ...input, jobId: childId }), { state: 'done', jobId: childId });
  assert.deepEqual(calls.savedPages, [1]);
  assert.equal(state.stored.published.title, 'Cups');
});

test('manual cut rework hands the same failed queue row to one child before waking the scheduler', async () => {
  const { service, manual, calls, state } = await failedBatchFixture();
  const otherBook = structuredClone(state.batch.books[1]);
  const parent = state.link;
  const two = await Promise.allSettled([
    manual.rework(parent, url, 'image', 1, 'The cup falls between two hands.'),
    manual.rework(parent, url, 'image', 1, 'The cup falls between two hands.'),
  ]);
  assert.equal(two[0].value.id, childId);
  assert.equal(two[1].reason.code, 'changed');
  assert.equal(calls.retries.length, 1);
  assert.equal(calls.retries[0].body.panel, 1);
  assert.equal(calls.batchLocks, 1);
  assert.equal(calls.wake, 1);
  assert.equal(state.batch.books[0].stage, 'comic');
  assert.deepEqual(state.batch.books[0].sections[0], { key: book.key, state: 'waiting', jobId: childId, retryStages: ['review'] });
  assert.deepEqual(state.batch.books[1], otherBook);
  Object.assign(state.remote, { stage: 'review', status: 'failed', error: { code: 'image', message: 'panel 1 did not pass review' } });
  assert.deepEqual(await service.run(book, { ...input, jobId: childId }), { state: 'failed', jobId: childId, detail: 'review:image:reviewRejected' });
  assert.equal(calls.retries.length, 1);
});

test('PostgreSQL commits or rolls back the manual child link and queue handoff together',
  { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async () => {
    const pool = new pg.Pool({ connectionString: process.env.PDFIT_TEST_DATABASE_URL, max: 1 });
    try {
      const store = createStudyComicStore(pool);
      const initial = failedBatch();
      const connection = await pool.connect();
      let parent;
      try {
        await connection.query(`
          CREATE TEMP TABLE study_comic_jobs(folder text, filename text, section_key text, phase text);
          SET search_path TO pg_temp;
          CREATE TEMP TABLE study_comics(folder text, filename text, section_key text, revision uuid,
            source text, draft jsonb, published jsonb, published_source text, published_revision uuid);
          CREATE TEMP TABLE study_comicai_jobs(id uuid PRIMARY KEY, folder text, filename text, section_key text,
            section jsonb, url text, language text, revision uuid, source text, imported boolean DEFAULT false,
            kind text, set_name text, published_revision uuid, job_order bigint GENERATED ALWAYS AS IDENTITY);
          CREATE TEMP TABLE allowed_queue_state(state text PRIMARY KEY);
          INSERT INTO allowed_queue_state VALUES ('failed');
          CREATE TEMP TABLE study_comic_batch(singleton boolean PRIMARY KEY, body jsonb NOT NULL,
            first_state text GENERATED ALWAYS AS (body #>> '{books,0,sections,0,state}') STORED,
            CONSTRAINT handoff_commit_gate FOREIGN KEY(first_state) REFERENCES allowed_queue_state(state)
              DEFERRABLE INITIALLY DEFERRED);
        `);
        parent = await store.comicAiLinks.add({ ...book, id: jobId, section, url, language: input.language,
          revision: null, source: 'source-hash', kind: 'production' }, connection);
        await connection.query('INSERT INTO study_comic_batch(singleton, body) VALUES (true,$1)', [initial]);
      } finally {
        connection.release();
      }

      const accepted = [];
      const request = async (address, init) => {
        assert.equal(new URL(address).origin, url);
        if (init.method === 'GET') {
          assert.equal(address, `${url}/v1/jobs/${jobId}`);
          return Response.json({ id: jobId, status: 'failed', stage: 'review', artifacts: { storyboard }, error: { code: 'image' } });
        }
        assert.equal(init.method, 'POST');
        assert.equal(address, `${url}/v1/jobs/${jobId}/retry`);
        const body = JSON.parse(init.body);
        assert.equal(body.from, 'art');
        assert.equal(body.panel, 1);
        accepted.push(init.headers['Idempotency-Key']);
        return Response.json({ id: childId }, { status: 202 });
      };
      const manual = createComicAiJobs(store, { comicAiUrl: async () => url }, undefined, request, undefined, undefined,
        { followManualBatchRetry: true });
      const rework = () => manual.rework(parent, url, 'image', 1, 'The cup falls between two hands.');
      const loadBatch = async () => (await pool.query('SELECT body FROM study_comic_batch WHERE singleton')).rows[0].body;
      let wakes = 0;
      onStudyBatchHandoff(pool, () => { wakes++; });

      // The FK accepts both writes within the transaction and rejects the queue state at COMMIT.
      await assert.rejects(rework, { code: '23503', constraint: 'handoff_commit_gate' });
      assert.equal(accepted.length, 1);
      assert.equal(wakes, 0);
      assert.deepEqual(await store.comicAiLinks.latest(book), parent);
      assert.equal(await store.comicAiLinks.byId(childId), null);
      assert.deepEqual(await loadBatch(), initial);

      await pool.query("INSERT INTO allowed_queue_state VALUES ('waiting')");
      assert.equal((await rework()).id, childId);
      assert.equal(accepted.length, 2);
      assert.match(accepted[0], /^[a-f0-9]{64}$/);
      assert.equal(accepted[1], accepted[0]);
      assert.equal(wakes, 1);
      assert.equal((await store.comicAiLinks.latest(book)).id, childId);
      assert.deepEqual(await store.comicAiLinks.byId(jobId), parent);
      const saved = await loadBatch();
      assert.equal(saved.id, initial.id);
      assert.equal(saved.status, 'running');
      assert.equal(saved.books[0].stage, 'comic');
      assert.deepEqual(saved.books[0].sections[0], { key: book.key, state: 'waiting', jobId: childId, retryStages: ['review'] });
      assert.deepEqual(saved.books[1], initial.books[1]);
    } finally {
      await pool.end();
    }
  });

test('paused batches, unrelated links, requeued rows and automatic retries keep the queue untouched', async () => {
  for (const [change, automatic] of [
    [batch => { batch.status = 'paused'; }],
    [batch => { batch.books[0].sections[0].jobId = 'different-failure'; }],
    [batch => { batch.books[0].sections[0].state = 'pending'; }],
    [() => {}, true],
  ]) {
    const { service, manual, calls, state } = await failedBatchFixture();
    change(state.batch);
    const before = structuredClone(state.batch);
    if (automatic) await service.run(book, { ...input, jobId, retry: true });
    else await manual.retry(state.link, url);
    assert.equal(calls.retries.length, 1);
    assert.equal(calls.batchLocks, automatic ? 0 : 1);
    assert.equal(calls.wake, 0);
    assert.deepEqual(state.batch, before);
  }
});

test('a tracked child does not complete against its older publication; a valid import updates the job identity', async () => {
  const { service, manual, calls, state } = await failedBatchFixture();
  const previousPublication = { title: 'Earlier edition' };
  state.stored = { revision: previousRevision, imageRevision: previousRevision, published: previousPublication };
  state.link.revision = previousRevision;
  await manual.retry(state.link, url);
  assert.deepEqual(await service.run(book, { ...input, jobId: childId }), { state: 'waiting', jobId: childId, detail: 'art' });
  Object.assign(state.remote, { status: 'succeeded', stage: 'assemble', artifacts: { storyboard } });
  assert.deepEqual(await service.run(book, { ...input, jobId: childId }), { state: 'failed', jobId: childId, detail: 'image' });
  assert.deepEqual(state.stored.published, previousPublication);
  assert.equal(calls.savedPages.length, 0);
  state.remote.artifacts = { storyboard, assemble: { pages: [{ page: 1, layoutId: 'single', width: 8, height: 8 }] } };
  state.page = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ffffff' } }).png().toBuffer();
  assert.deepEqual(await service.run(book, { ...input, jobId: childId }), { state: 'done', jobId: childId });
  for (const [imported, publishedRevision, expectedId] of [
    [true, revision, childId], [false, revision, jobId], [true, previousRevision, jobId], [true, null, jobId],
  ]) {
    Object.assign(state.link, { imported, publishedRevision });
    assert.deepEqual(await service.run(book, { ...input, jobId, retry: true }), { state: 'done', jobId: expectedId });
  }
  assert.equal(calls.retries.length, 1);
  assert.deepEqual(calls.savedPages, [1]);
});
