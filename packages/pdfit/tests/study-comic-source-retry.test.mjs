import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDF_PAGE_REVISION_HEADER } from '../dist/common/protocol/pdf-page-edit/index.js';
import { StudyComicModel } from '../dist/front/components/study-comic/model.js';
import { studyComicQueue } from '../dist/front/components/study-comic/queue.js';
import { comicKeys } from '../dist/front/components/study-comic/resource.js';
import { studyMessages } from '../dist/front/i18n/studyMessages.js';
import { PdfPageEditError } from '../dist/server/pdf-page-edit/editPdfPage.js';
import { LibraryOfflineError, LIBRARY_VOLUME_COOLDOWN_MS } from '../dist/server/services/libraryVolume.js';
import { createOcrService } from '../dist/server/ocr/ocrService.js';
import { createStudyComicRouter } from '../dist/server/study-comic/router.js';

const book = { folder: 'test', filename: 'chapter.pdf', key: '0.1' };
const section = { key: book.key, title: 'Tokens', first: 2, last: 3 };
const setId = '20000000-0000-0000-0000-000000000001';
const revision = '30000000-0000-0000-0000-000000000002';
const record = { revision, source: 'original', published: { title: 'Previous' } };
const jobId = '40000000-0000-0000-0000-000000000003';
const settle = () => new Promise(setImmediate);
const offline = () => new LibraryOfflineError('private path', 'cooldown');
const failure = (code = 'sourceCooldown', status = 503, after = '15') =>
  Response.json({ code }, { status, headers: { 'Retry-After': after } });

// Run the Express router in memory. Neither a database nor a listening socket is needed.
function server(source, saved = null) {
  const calls = { guard: 0, remote: 0 };
  const store = {
    get: async () => saved,
    comicAiLinks: { latest: async () => null, add: async link => link },
    jobs: { guard: async (_book, run) => { calls.guard++; return run({}); } },
  };
  const education = {
    comicAiUrl: async () => 'http://comic.invalid',
    library: { snapshot: async () => ({ set: { name: 'Set', settings: { characters: [] }, references: [] }, episodes: [{}] }) },
  };
  const router = createStudyComicRouter({ store, education, request: async () => {
    calls.remote++;
    return Response.json({ id: jobId });
  } }, source);
  function dispatch(url, options = {}) {
    return new Promise((resolve, reject) => {
      const headers = new Headers(options.headers);
      const request = { method: options.method ?? 'GET', url, query: book, get: key => headers.get(key),
        body: options.body && JSON.parse(options.body) };
      const result = { headers: new Headers(), status: 200 };
      router(request, {
        set(key, value) { result.headers.set(key, value); return this; },
        status(value) { result.status = value; return this; },
        json(value) { resolve(Response.json(value, result)); },
        sendStatus(status) { resolve(new Response(null, { status })); },
      }, error => reject(error ?? Error('Unexpected route')));
    });
  }
  return { calls, dispatch };
}

async function open(t, post, saved = null, freshness = () => Response.json({ stale: false }), admission) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const review = t.mock.method(studyComicQueue, 'review', () => {});
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.includes('/saved?') && requests.length && admission) return admission();
    if (url.includes('/saved?')) return Response.json({ record: saved, progress: null, error: null });
    if (url.includes('/freshness?')) return freshness();
    if (url.endsWith('/library/sets')) return Response.json({ comicAiConfigured: true, sets: [{ id: setId, episodeCount: 1 }] });
    requests.push({ url, options: { method: options.method, body: options.body, headers: { ...options.headers } } });
    return post(url, options, requests.length);
  });
  const model = new StudyComicModel();
  t.after(model.close);
  model.show({ ...book, sourceRevision: 'pdf-a' }, section, 'ko');
  await settle();
  return { model, requests, review };
}

describe('study comic source recovery', () => {
  for (const phase of ['snapshot', 'context']) {
    it('retries ' + phase + ' before admission once with identical input and a checked PDF revision', async t => {
      const saved = phase === 'context' ? record : null;
      let snapshots = 0;
      const { dispatch, calls } = server({
        async snapshot(_book, pdfRevision) {
          assert.equal(pdfRevision, 'pdf-a');
          if (++snapshots === 1 && phase === 'snapshot') throw offline();
          return { section, pages: [{ page: 2, text: 'A token is a unit of text.' }], hash: 'verified' };
        },
        async context(_book, pages) {
          if (snapshots === 1 && phase === 'context') throw offline();
          return { pages, outline: [], preface: [] };
        },
      }, saved);
      const { model, requests, review } = await open(t, (_url, options) => dispatch('/', options), saved);
      if (saved) await model.chooseEducationSet();
      model.setBookSummary('Chapter summary');
      const creating = model.createProduction();
      await settle();
      assert.equal(model.waitingForSource, true);
      assert.equal(model.processing, true);
      await model.createProduction();
      t.mock.timers.tick(LIBRARY_VOLUME_COOLDOWN_MS - 1);
      await settle();
      assert.equal(requests.length, 1);
      assert.deepEqual(calls, { guard: 0, remote: 0 });
      t.mock.timers.tick(1);
      await creating;
      assert.equal(snapshots, 2);
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[0], requests[1]);
      assert.equal(JSON.parse(requests[1].options.body).mode, saved ? 'rewrite' : 'initial');
      assert.deepEqual(calls, { guard: 1, remote: 1 });
      assert.equal(review.mock.callCount(), 1);
      assert.equal(model.waitingForSource, false);
    });
  }

  it('rejects a PDF revision change during cooldown before any remote job or section lock', async t => {
    let version;
    const { dispatch, calls } = server({ async snapshot(_book, pdfRevision) {
      if (!version) throw offline();
      if (version !== pdfRevision) throw new PdfPageEditError('conflict');
      throw Error('Expected mismatched version');
    } });
    const { model } = await open(t, (_url, options) => dispatch('/', options));
    const pending = model.createProduction();
    await settle();
    version = 'pdf-b';
    t.mock.timers.tick(15000);
    await pending;
    assert.equal(model.error, 'changed');
    assert.deepEqual(calls, { guard: 0, remote: 0 });
  });

  it('stops after the second cooldown and keeps the selected set', async t => {
    const { model, requests } = await open(t, () => failure('sourceCooldown', 503, '2'));
    const pending = model.createProduction();
    await settle();
    t.mock.timers.tick(2000);
    await pending;
    assert.equal(requests.length, 2);
    assert.equal(model.error, 'sourceCooldown');
    assert.equal(model.processing, false);
    assert.equal(model.picker.selected, setId);
  });

  for (const action of ['close', 'switch', 'cancel']) {
    it('does not resubmit after ' + action, async t => {
      const { model, requests } = await open(t, () => failure(), record);
      await model.chooseEducationSet();
      const pending = model.createProduction();
      await settle();
      assert.equal(model.waitingForSource, true);
      if (action === 'switch') model.show({ ...book, filename: 'other.pdf' }, section, 'ko');
      else if (action === 'cancel') model.closePicker();
      else model.close();
      await pending;
      t.mock.timers.tick(16000);
      await settle();
      assert.equal(requests.length, 1);
      assert.equal(model.waitingForSource, false);
      assert.equal(model.processing, false);
      assert.equal(model.error, null);
    });
  }

  for (const mode of ['gateway', 'disconnect']) {
    it('finds a late production job after ' + mode + ' without submitting twice', async t => {
      let reads = 0;
      const job = { id: jobId, kind: 'production', section };
      const { model, requests, review } = await open(t, () => {
        if (mode === 'disconnect') throw new TypeError('connection lost');
        return new Response('Gateway timeout', { status: 504 });
      }, null, undefined, () => Response.json(++reads < 2 ? { progress: null } : { progress: { stage: 'script' }, job }));
      const submit = model.createProduction();
      await settle();
      assert.equal(model.processing, true);
      assert.equal(model.waitingForSource, false);
      t.mock.timers.tick(5000);
      await submit;
      assert.equal(requests.length, 1);
      assert.deepEqual(review.mock.calls[0].arguments, [job]);
      assert.equal(model.error, null);
    });
  }

  it('bounds recovery when a gateway remains unavailable', async t => {
    let reads = 0;
    const { model, requests, review } = await open(t, () => new Response('', { status: 524 }), null, undefined, () => {
      reads++;
      return new Response('', { status: 502 });
    });
    const submit = model.createProduction();
    for (const delay of [5000, 10000, 15000, 20000, 25000]) {
      await settle();
      t.mock.timers.tick(delay);
    }
    await submit;
    assert.equal(reads, 6);
    assert.equal(requests.length, 1);
    assert.equal(review.mock.callCount(), 0);
    assert.equal(model.processing, false);
    assert.equal(model.error, 'failed');
  });

  it('does not open another section or follow a late admission after closing', async t => {
    let reads = 0;
    const { model, requests, review } = await open(t, () => new Response('', { status: 502 }), null, undefined, () => {
      reads++;
      return Response.json({ progress: { stage: 'script' }, job: { id: jobId, kind: 'production', section: { ...section, key: 'different' } } });
    });
    const submit = model.createProduction();
    await settle();
    model.close();
    await submit;
    t.mock.timers.tick(60000);
    assert.equal(reads, 1);
    assert.equal(requests.length, 1);
    assert.equal(review.mock.callCount(), 0);
  });

  it('never retries other failures, invalid delays or a non-registration POST', async t => {
    const responses = [failure('educationImage'), failure('sourceCooldown', 500), failure('sourceCooldown', 503, 'Infinity'), failure()];
    const { model, requests } = await open(t, () => responses.shift());
    for (let i = 0; i < 3; i++) await model.createProduction();
    await model.run('resume');
    assert.equal(requests.length, 4);
    assert.equal(model.waitingForSource, false);
  });

  it('preserves a volume timeout through page count and batched OCR without starting a scan', async t => {
    t.mock.method(console, 'warn', () => {});
    const source = createOcrService({
      resolveSourcePath: async (_folder, _name, reportFailure) => {
        if (reportFailure) throw new LibraryOfflineError('private path', 'timeout');
        return null;
      },
      submit: () => assert.fail('No OCR task expected'),
    });
    await assert.rejects(source.pdfPageCount(book.folder, book.filename), { status: 404 });
    const { dispatch, calls } = server({
      snapshot: () => source.pdfPageCount(book.folder, book.filename, true),
    });
    await assert.rejects(source.getCachedPages(book.folder, book.filename, [1]), { volumeFailure: 'timeout' });
    const response = await dispatch('/', { method: 'POST', body: JSON.stringify({ mode: 'initial', setId, language: 'ko', revision: null }) });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Retry-After'), String(LIBRARY_VOLUME_COOLDOWN_MS / 1000));
    assert.deepEqual(await response.json(), { code: 'sourceCooldown' });
    assert.deepEqual(calls, { guard: 0, remote: 0 });
  });

  it('keeps the retry signal out of save, render and unrelated read errors', async t => {
    t.mock.method(console, 'warn', () => {});
    for (const [mode, reason] of [['save', 'cooldown'], ['render', 'cooldown'], ['initial', 'busy'], ['initial', 'io']]) {
      const { dispatch, calls } = server({
        async snapshot() { throw new LibraryOfflineError('private path', reason); },
      });
      const response = await dispatch('/', { method: 'POST', body: JSON.stringify({ mode, setId, language: 'ko', revision: null }) });
      assert.equal(response.headers.has('Retry-After'), false);
      assert.deepEqual(await response.json(), { code: 'failed' });
      assert.deepEqual(calls, { guard: 0, remote: 0 });
    }
  });

  it('keeps the one OCR repair independent of the one cooldown retry', async t => {
    const { model, requests } = await open(t, (url, _options, index) => {
      if (url === '/api/ocr/page') return Response.json({ text: 'A token', pageIndex: 1, source: 'vision',
        cached: false, pageCount: 3, durationMs: 4 });
      if (index === 1) return Response.json({ code: 'ocr', missingPages: [2] }, { status: 409 });
      return failure();
    });
    const pending = model.createProduction();
    await settle();
    assert.equal(model.waitingForSource, true);
    t.mock.timers.tick(15000);
    await pending;
    assert.equal(requests.length, 4);
    assert.equal(requests[1].url, '/api/ocr/page');
    assert.deepEqual(requests[0], requests[2]);
    assert.deepEqual(requests[2], requests[3]);
    assert.equal(model.error, 'sourceCooldown');
  });

  it('distinguishes an unchecked source from a changed or identical source and preserves the saved copy', async t => {
    let result;
    const { dispatch } = server({ async snapshot() {
      if (!result) throw offline();
      if (result === 'conflict') throw new PdfPageEditError('conflict');
      return { hash: result };
    } }, record);
    const unavailable = await dispatch('/freshness');
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.has('Retry-After'), false);
    assert.deepEqual(await unavailable.json(), { stale: null });
    const { model } = await open(t, () => assert.fail(), record, () => dispatch('/freshness'));
    assert.equal(model.status.stale, null);
    assert.equal(model.sourceVerified, false);
    assert.equal(model.status.record.published.title, 'Previous');
    for (result of ['new', 'conflict', 'original']) {
      model.show(book, section, 'ko');
      await settle();
      assert.equal(model.status.stale, result !== 'original');
      assert.equal(model.sourceVerified, true);
    }
  });

  it('provides all twelve translations for retry, unavailable and unchecked messages', () => {
    for (const key of [comicKeys.waitingForSource, comicKeys.sourceCooldown, comicKeys.sourceUnchecked]) {
      assert.equal(studyMessages[key].length, 12);
      assert.ok(studyMessages[key].every(value => value.trim()));
    }
  });
});
