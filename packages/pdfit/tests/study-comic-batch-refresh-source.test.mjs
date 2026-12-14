import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBatchComics } from '../dist/server/study-comic/batchComics.js';
import { createComicSource } from '../dist/server/study-comic/source.js';

const book = { folder: 'AI', filename: 'book.pdf', key: '1' };
const parentId = '20000000-0000-4000-8000-000000000001';
const childId = '20000000-0000-4000-8000-000000000002';
const input = { setId: '10000000-0000-4000-8000-000000000001', language: 'ko', title: 'Cups',
  jobId: parentId, retry: true, refreshSource: true };
const changed = { state: 'failed', jobId: parentId, detail: 'changed' };
const queued = { state: 'waiting', jobId: childId, detail: 'objectives' };

async function fixture() {
  const entries = [{ key: '1', title: 'Cups', page: 1, depth: 0 }, { key: '2', title: 'Pens', page: 2, depth: 0 }];
  const state = { version: 'a'.repeat(64), text: 'Old OCR.', stored: null, disconnect: false };
  const ocr = {
    pdfPageCount: async () => 2,
    getCachedPage: async (_folder, _filename, index) => ({ source: 'vision', edited: true,
      text: index === 0 ? state.text : 'Pens\nOther section.' }),
  };
  const read = async () => entries;
  const source = createComicSource(ocr, { version: async () => state.version, write: async (_, __, save) => {
    const result = await save();
    if (state.laterEdit) state.text = state.laterEdit;
    return result;
  } }, read);
  const { section, hash } = await source.snapshot(book);
  const url = 'http://comicai.test';
  const parent = { ...book, id: parentId, url, source: hash, section, revision: null, imported: false,
    language: 'ko', kind: 'production', setName: 'Set' };
  state.latest = parent;
  state.text = 'Corrected OCR.';
  const job = { id: parentId, kind: 'production', setName: 'Set', stage: 'scenario', status: 'failed', artifacts: { objectives: {} },
    error: { code: 'script', message: 'Invalid evidence' } };
  const posts = [];
  const connection = {};
  const store = {
    get: async (_book, tx) => tx ? state.duringAdmission ?? state.stored : state.stored,
    jobs: { guard: async (_book, work) => work(connection) },
    comicAiLinks: {
      latest: async (_book, tx) => tx ? state.concurrent ?? state.latest : state.latest,
      byId: async id => id === parent.id ? parent : null,
      add: async link => (state.latest = { ...link, imported: false }),
    },
  };
  const options = { store, education: { comicAiUrl: async () => url, library: {
    snapshot: async () => ({ set: { name: 'Set', settings: { characters: [] }, references: [] }, episodes: [{}] }),
  } }, request: async (address, init) => {
    if (init.method === 'POST') {
      posts.push({ address, key: init.headers['Idempotency-Key'], body: JSON.parse(init.body) });
      if (state.disconnect) throw new Error('lost response');
      return Response.json({ id: childId }, { status: 202 });
    }
    if (address.endsWith('/' + parentId)) return Response.json(job);
    return Response.json({ id: childId, stage: 'objectives', status: 'running', artifacts: {} });
  } };
  const run = (patch = {}) => createBatchComics(options, source, ocr, { getBookOutline: read }).run(book, { ...input, ...patch });
  return { state, parent, job, entries, posts, run };
}

test('a corrected section starts from objectives once, including recovery before its batch row is updated', async () => {
  const { state, parent, posts, run } = await fixture();
  const before = structuredClone(parent);
  assert.deepEqual(await run(), queued);
  assert.notEqual(state.latest.source, parent.source);
  assert.deepEqual(parent, before);
  assert.deepEqual(await run(), queued);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].address, parent.url + '/v1/jobs');
  assert.equal(posts[0].body.kind, 'production');
  assert.equal(posts[0].body.through, 'assemble');
  assert.deepEqual(posts[0].body.input.source.pages, [{ page: 1, text: 'Corrected OCR.' }]);
  assert.equal(posts[0].body.input.previous, undefined);
});

test('a lost acknowledgement reuses the idempotency key and payload after a worker restart', async () => {
  const { state, posts, run } = await fixture();
  state.disconnect = true;
  assert.deepEqual(await run(), { state: 'waiting', jobId: parentId, detail: 'comicaiConnection' });
  state.disconnect = false;
  assert.deepEqual(await run(), queued);
  assert.match(posts[0].key, /^[a-f0-9]{64}$/);
  assert.deepEqual(posts[0], posts[1]);
});

test('only the same section, PDF revision and exact scenario script failure can use corrected OCR', async () => {
  for (const invalidate of [
    f => { f.state.text = 'Old OCR.'; },
    f => { f.state.laterEdit = 'Changed again before admission.'; },
    f => { f.state.version = 'b'.repeat(64); },
    f => { f.parent.source = 'legacy'; },
    f => { f.entries[1].title = 'Different boundary'; },
    f => { f.job.stage = 'review'; },
    f => { f.job.kind = 'episode'; },
    f => { f.job.setName = 'Other set'; },
    f => { f.job.status = 'cancelled'; },
    f => { f.job.error.message = 'timeout'; },
    f => { f.state.stored = { revision: 'draft' }; },
    f => { f.state.duringAdmission = { revision: 'published', published: {} }; },
    f => { f.state.concurrent = { ...f.parent, id: childId }; },
  ]) {
    const f = await fixture();
    invalidate(f);
    assert.deepEqual(await f.run(), changed, String(invalidate));
    assert.equal(f.posts.length, 0);
  }
  const f = await fixture();
  assert.deepEqual(await f.run({ title: 'Renamed' }), changed);
  assert.deepEqual(await f.run({ retry: false }), changed);
  assert.equal(f.posts.length, 0);
});

test('a different latest link is never restarted or adopted without matching parent and corrected source', async () => {
  const { state, parent, job, posts, run } = await fixture();
  assert.deepEqual(await run(), queued);
  const saved = state.latest;
  for (const patch of [{ kind: 'episode' }, { url: 'http://elsewhere.test' }, { source: parent.source },
    { key: '2' }, { filename: 'other.pdf' }, { language: 'en' }, { setName: 'other' }, { imported: true }]) {
    state.latest = { ...saved, ...patch };
    assert.deepEqual(await run(), changed);
  }
  state.latest = saved;
  job.stage = 'art';
  assert.deepEqual(await run(), changed);
  assert.equal(posts.length, 1);
});
