import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findPdfChunk } from '../dist/common/protocol/pdfChunks.js';
import { RippleDownloads, rippleOrder } from '../dist/front/viewer/chunks/ripple.js';
import { ChunkWorkers } from '../dist/front/viewer/chunks/workers.js';
import { fetchChunk, fetchChunkManifest, rippleLimit } from '../dist/front/viewer/chunks/http.js';
import { ChunkPdfProvider } from '../dist/front/viewer/chunks/index.js';
import { DocumentLoadSource } from '../dist/front/viewer/documentLoadSource.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const url = '/api/folders/books/files/test.pdf?pageEditRevision=r1';
const generation = 'b'.repeat(64);
const pages = n => Array.from({length: n}, (_, index) => ({ index, widthPts: 600, heightPts: 800, rotation: 0 }));
const book = n => ({
  generation, pageCount: n, pages: pages(n), revision: 'r1', chunkSize: 20,
  chunks: Array.from({length: Math.ceil(n / 20)}, (_, i) => ({
    id: i + 1, start: i * 20 + 1, end: Math.min(n, (i + 1) * 20),
  })),
});
const data = id => new Blob(['%PDF-' + id], {type: 'application/pdf'});
const response = (id, overrides = {}) => new Response(data(id), {
  headers: { 'X-Pdfit-Chunk-Generation': generation, 'X-Pdfit-Chunk-Id': String(id), ...overrides },
});

function harness(t, {count = 20, limit = 6} = {}) {
  const pending = new Map(), calls = [], failures = [], loaded = [];
  const source = new DocumentLoadSource();
  const {chunks} = book(count * 20);
  const loader = new RippleDownloads({
    chunks, progress: source.beginChunks(chunks), limit, received: id => loaded.push(id), failed: error => failures.push(error),
    download(id, signal, urgent) {
      assert.equal(pending.has(id), false, 'duplicate fetch');
      const next = Promise.withResolvers();
      pending.set(id, next);
      calls.push({ id, signal, urgent });
      return next.promise;
    },
  });
  t.after(() => loader.dispose());
  const complete = async (...ids) => {
    for (const id of ids) {
      pending.get(id).resolve(data(id));
      pending.delete(id);
    }
    await tick();
  };
  return {loader, calls, pending, failures, loaded, complete, source};
}

test('header blocks show out-of-order downloads, background failure and retry at their actual positions', async t => {
  const {loader, pending, complete, source} = harness(t, { count: 5 });
  const states = () => source.chunkBlocks.map(block => block.state);
  loader.observe(45, [], true);
  assert.deepEqual(states(), ['pending','pending','loading','pending','pending']);
  await complete(3);
  loader.firstPaint();
  assert.deepEqual(states(), ['pending','loading','received','loading','pending']);
  const version = source.getChunkVersion();
  pending.get(2).reject({status:503});
  pending.delete(2);
  await tick();
  assert.ok(source.getChunkVersion() > version);
  assert.deepEqual(states(), ['pending','failed','received','loading','pending']);
  loader.observe(21, [], true);
  assert.equal(states()[1], 'loading');
  await complete(2,4);
  assert.deepEqual(source.getChunkProgress(), {loaded:3, total:5});
  await complete(...pending.keys());
  assert.deepEqual(states(), Array(5).fill('received'));
});

test('ripple keeps expanding to both edges without gaps', () => {
  const { chunks } = book(235);
  assert.deepEqual([1,20,21,40,41,235].map(n => findPdfChunk(chunks, n).id), [1,1,2,2,3,12]);
  assert.throws(() => findPdfChunk(chunks, 0), RangeError);
  assert.throws(() => findPdfChunk(chunks, 236), RangeError);
  for (let count = 1; count <= 70; count++) for (let start = 1; start <= count; start++) {
    const order = [start, ...rippleOrder(start, count)];
    assert.equal(order.length, count);
    assert.equal(new Set(order).size, count);
    assert.ok(order.every((id, i) => id >= 1 && id <= count &&
      (i === 0 || Math.abs(id - start) >= Math.abs(order[i - 1] - start))));
  }
});

test('one initial chunk, first paint then whole stages of 2, 4, 6', async t => {
  const {loader, pending, complete, calls, loaded} = harness(t);
  loader.observe(87, [], true);
  assert.deepEqual([...pending.keys()], [5]);
  await complete(5);
  assert.equal(pending.size, 0);
  loader.firstPaint();
  assert.deepEqual([...pending.keys()], [4,6]);
  await complete(4);
  assert.deepEqual([...pending.keys()], [6]);
  await complete(6);
  assert.deepEqual([...pending.keys()], [2,3,7,8]);
  await complete(3,7,2,8);
  assert.deepEqual([...pending.keys()], [1,9,10,11,12,13]);
  await complete(...pending.keys());
  assert.deepEqual([...pending.keys()], [14,15,16,17,18,19]);
  await complete(...pending.keys());
  await complete(20);
  assert.equal(new Set(loaded).size, 20);
  assert.equal(calls.length, 20);
  assert.equal(pending.size, 0);
});

test('debounced jump while saturated preserves old fetches and replaces waiting destinations', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {loader, pending, complete, calls} = harness(t);
  loader.observe(87, [], true);
  await complete(5);
  loader.firstPaint();
  await complete(4,6);
  await complete(3,7,2,8);
  loader.observe(281, []);
  t.mock.timers.tick(90);
  loader.observe(335, []);
  t.mock.timers.tick(99);
  assert.equal(pending.size, 6);
  t.mock.timers.tick(1);
  assert.equal(pending.size, 7);
  assert.equal(calls.at(-1).id, 17);
  assert.equal(calls.at(-1).urgent, true);
  loader.observe(301, []);
  t.mock.timers.tick(100);
  loader.observe(381, []);
  t.mock.timers.tick(100);
  assert.equal(pending.size, 7);
  await complete(11);
  assert.equal(calls.at(-1).id, 20);
  assert.equal(calls.at(-1).urgent, true);
  assert.ok(calls.every(c => !c.signal.aborted));
  await complete(...pending.keys());
  assert.deepEqual([...pending.keys()], [18,19]);
  await complete(19,18);
  assert.deepEqual([...pending.keys()], [14,15,16]);
  await complete(...pending.keys());
  assert.equal(calls.length, 20);
});

test('HTTP/1.1 limits full waves to four while preserving the foreground lane', async t => {
  const {loader, pending, complete} = harness(t, {limit: 4});
  loader.observe(1, [], true);
  await complete(1);
  loader.firstPaint();
  await complete(2,3);
  await complete(4,5,6,7);
  assert.deepEqual([...pending.keys()], [8,9,10,11]);
  loader.observe(400, [], true);
  assert.deepEqual([...pending.keys()], [8,9,10,11,20]);
  await complete(20,8,9);
  assert.deepEqual([...pending.keys()], [10,11,18,19]);
});

test('a missing chunk after a successful manifest wakes waiters and returns to the original file', async t => {
  const {loader, pending, complete, failures} = harness(t);
  loader.observe(1, [], true);
  await complete(1);
  loader.firstPaint();
  const waiter = loader.wait(3);
  pending.get(2).reject({ status: 202 });
  await assert.rejects(waiter, { name:'AbortError' });
  await tick();
  assert.deepEqual(failures, [{ status:202 }]);
});

test('one or two core budgets retain the active spread during warm-up', async () => {
  for (const limit of [1,2]) {
    const opened = [], closed = [];
    let count = 0;
    const create = async () => {
      const worker = ++count;
      return {
        async open(blob) {
          const id = Number((await blob.text()).slice(5));
          opened.push(id);
          return {pageCount:20, pages:pages(20)};
        },
        dispose() { closed.push(worker); },
      };
    };
    const workers = new ChunkWorkers(book(200), () => 1, id => id <= 2, create, limit);
    const draw = id => workers.draw(id, data(id), undefined, async () => ({source:{}}));
    await draw(1);
    await draw(2);
    for (let i = 3; i <= 10; ++i) workers.prepare(i, data(i));
    await tick();
    await draw(2);
    await draw(1);
    assert.deepEqual(opened, [1,2]);
    assert.equal(count, 2);
    workers.dispose();
    await tick();
    assert.equal(new Set(closed).size, count);
  }
});

test('page changes before first frame do not strand requests, spread requests can finish independently', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {loader, pending, complete, calls} = harness(t);
  loader.observe(18, [], true);
  loader.observe(19, [19]);
  t.mock.timers.tick(100);
  assert.deepEqual([...pending.keys()], [1]);
  loader.observe(20, [20,21]);
  t.mock.timers.tick(100);
  assert.deepEqual([...pending.keys()], [1,2]);
  const first = new AbortController();
  const stale = loader.wait(1, first.signal);
  first.abort();
  await assert.rejects(stale, { name: 'AbortError' });
  assert.equal(calls[0].signal.aborted, false);
  loader.observe(21, [21]);
  t.mock.timers.tick(100);
  assert.equal(calls.length, 2);
  await complete(2);
  assert.equal(await (await loader.wait(2)).text(), '%PDF-2');
  loader.firstPaint();
  assert.deepEqual([...pending.keys()], [1,3,4]);
  const late = loader.wait(20);
  loader.observe(381, []);
  loader.dispose();
  await assert.rejects(late, {name: 'AbortError'});
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 4);
  assert.ok(calls.every(c => c.signal.aborted));
});

test('HTTP/1.1 leaves slots for SSE and the current page, checks revision and generation', async t => {
  const signal = new AbortController().signal;
  const manifest = book(41);
  const expected = 'https://localhost' + url;
  let reply = Response.json(manifest);
  Object.defineProperty(reply, 'url', { value: expected });
  t.mock.method(performance, 'getEntriesByName', key => key === expected ? [{nextHopProtocol:'http/1.1'}] : []);
  const sent = t.mock.method(globalThis, 'fetch', async () => reply);
  const result = await fetchChunkManifest(url, signal, 35);
  assert.equal(rippleLimit(result), 4);
  assert.match(sent.mock.calls[0].arguments[0], /chunks\/manifest\?pageEditRevision=r1&page=35/);
  reply = new Response(null, {status:202});
  assert.equal(await fetchChunkManifest(url, signal), undefined);
  for (const invalid of [{id:2, start:20, end:40}, {id:2, start:22, end:40}, {id:5, start:21, end:40}]) {
    reply = Response.json({ ...manifest, chunks:[manifest.chunks[0], invalid, manifest.chunks[2]] });
    assert.equal(await fetchChunkManifest(url, signal), undefined);
  }
  reply = Response.json({ ...manifest, revision: 'r2' });
  await assert.rejects(fetchChunkManifest(url, signal), {status:409});
  reply = Response.json({error:'ACCOUNT_MISMATCH'}, {status:409});
  await assert.rejects(fetchChunkManifest(url, signal), {status:409, code:'ACCOUNT_MISMATCH'});
  reply = response(2, {'X-Pdfit-Chunk-Generation': 'x'});
  await assert.rejects(fetchChunk(url, manifest, 2, signal, false), {status:409});
  reply = response(2, {'Content-Length':'500'});
  await assert.rejects(fetchChunk(url, manifest, 2, signal, false), {status:422});
});

test('provider maps edited chunk ranges to local coordinates while publishing the full layout', async t => {
  const manifest = book(43);
  manifest.chunks = [{id:1,start:1,end:16}, {id:2,start:17,end:39}, {id:3,start:40,end:43}];
  const requests = [], opened = [], renders = [], errors = [], progress = [];
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const id = Number(target.match(/chunks\/(\d+)\?/)[1]);
    requests.push([id, init.priority]);
    return response(id);
  });
  const render = async task => {
    renders.push(task.pageIndex);
    return {source:{}, ...task};
  };
  const create = async () => ({
    async open(blob) {
      const id = Number((await blob.text()).slice(5));
      opened.push(id);
      const pageCount = [0,16,23,4][id];
      return {pageCount, pages: pages(pageCount)};
    },
    renderPreview: render, renderTile: render, renderRegion: render, dispose() {},
  });
  const source = new DocumentLoadSource();
  source.subscribe(() => {
    const {loaded,total} = source.getChunkProgress();
    if (loaded !== progress.at(-1)?.[0]) progress.push([loaded,total]);
  });
  const provider = new ChunkPdfProvider({url, manifest, initialPage: 43, onError: e => errors.push(e),
    onConflict: assert.fail, onProgress: source.beginChunks(manifest.chunks)}, create);
  t.after(() => provider.dispose());
  let frame;
  provider.attach({
    getState: () => ({viewMode:'single'}),
    subscribe: () => () => {},
    subscribePresentedFrame: fn => { frame = fn; return () => {}; },
  });
  assert.equal((await provider.open()).pageCount, 43);
  assert.equal((await provider.textPage(42)).pageIndex, 3);
  assert.equal((await provider.renderPreview({pageIndex:42})).pageIndex, 42);
  assert.equal((await provider.renderTile({pageIndex:41})).pageIndex, 41);
  assert.equal((await provider.renderRegion({pageIndex:40})).pageIndex, 40);
  assert.deepEqual(renders, [3,2,1]);
  assert.deepEqual(requests, [[3,'high']]);
  assert.deepEqual(source.chunkBlocks[2], {id:3,start:40,end:43,state:'received'});
  frame({paintedPageIndices:[42]});
  await provider.textPage(0);
  await tick();
  assert.deepEqual(requests, [[3,'high'],[1,'low'],[2,'low']]);
  assert.deepEqual(progress, [[0,3],[1,3],[2,3],[3,3]]);
  assert.deepEqual(opened, [3,2]);
  assert.equal(provider.canPrefetchPage(0), true);
  await provider.renderPreview({pageIndex: 0});
  assert.deepEqual(opened, [3,2,1]);
  assert.equal(requests.length, 3);
  assert.equal((await provider.textPage(16)).pageIndex, 0);
  assert.equal((await provider.textPage(38)).pageIndex, 22);
  assert.equal((await provider.textPage(39)).pageIndex, 0);
  assert.deepEqual(errors, []);
});

test('failed speculative previews trigger fallback only when entering the failed page', async t => {
  const errors = [];
  t.mock.method(globalThis, 'fetch', async () => response(1));
  const create = async () => ({
    async open() { return {pageCount:20, pages:pages(20)}; },
    async renderPreview() { throw new Error('cannot render'); },
    dispose() {},
  });
  const provider = new ChunkPdfProvider({url, manifest:book(20), onError: e => errors.push(e), onConflict: assert.fail}, create);
  t.after(() => provider.dispose());
  let view;
  provider.attach({
    getState: () => ({viewMode:'single'}),
    subscribe: fn => { view = fn; return () => {}; },
    subscribePresentedFrame: () => () => {},
  });
  await assert.rejects(provider.renderPreview({pageIndex:3}), /cannot render/);
  view({pageCount:20, activePage:2, visiblePages:[1]});
  assert.deepEqual(errors, []);
  view({pageCount:20, activePage:4, visiblePages:[3]});
  assert.equal(errors[0].status, 422);
  await assert.rejects(provider.open(), {name:'AbortError'});
});

test('same-chunk draws overlap in two workers and serialize for large sources or a single core', async () => {
  for (const [limit, size, parallel] of [[4, 100, 2], [4, 16*1024**2+1, 1], [1, 100, 1]]) {
    let instances = 0;
    const create = async () => ({
      id: ++instances,
      async open() { return {pageCount:20, pages:pages(20)}; },
      dispose() {},
    });
    const workers = new ChunkWorkers(book(40), () => 1, id => id === 1, create, limit);
    const gate = Promise.withResolvers();
    const started = [];
    const draws = Array.from({length:3}, () => workers.draw(1, {size}, undefined, async engine => {
      started.push(engine.id);
      await gate.promise;
      return {source:{}};
    }));
    await tick();
    assert.equal(new Set(started).size, parallel);
    assert.equal(started.length, parallel);
    assert.equal(instances, parallel);
    gate.resolve();
    await Promise.all(draws);
    assert.equal(started.length,3);
    assert.equal(workers.canPrefetch(2),limit > 1);
    workers.dispose();
  }
});

test('only prepares nearby chunks and reuses the same bytes when the destination changes', async () => {
  let center = 5;
  const opened = [];
  const create = async () => ({
    async open(blob) {
      opened.push(Number((await blob.text()).slice(5)));
      return {pageCount:20, pages:pages(20)};
    },
    dispose() {},
  });
  const workers = new ChunkWorkers(book(200), () => center, id => id === center, create, 4);
  for (const id of [5,4,6,3,7,2,8,1,9,10]) workers.prepare(id, data(id));
  await tick();
  assert.deepEqual(opened,[5,4,6]);
  center = 9;
  for (const id of [9,8,10]) workers.prepare(id,data(id));
  await tick();
  assert.deepEqual(opened,[5,4,6,9,8,10]);
  workers.dispose();
});

test('notifies the scheduler about received chunks without speculative network requests', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async target => {
    calls.push(target);
    return response(1);
  });
  const provider = new ChunkPdfProvider({url,manifest:book(60),onError:assert.fail,onConflict:assert.fail},
    async () => ({async open(){return {pageCount:20,pages:pages(20)};},dispose(){}}));
  t.after(() => provider.dispose());
  const readiness = [];
  const stop = provider.subscribePrefetchReady(() => readiness.push(provider.canPrefetchPage(0)));
  assert.equal(provider.canPrefetchPage(20),false);
  await provider.textPage(0);
  assert.deepEqual(readiness,[true]);
  assert.equal(provider.canPrefetchPage(20),false);
  assert.equal(calls.length,1);
  stop();
});

test('an aborted queued request never opens a document or poisons the next draw', async () => {
  const started = [];
  const gate = Promise.withResolvers();
  const workers = new ChunkWorkers(book(40), () => 1, id => id === 1, async () => ({
    async open() {return {pageCount:20,pages:pages(20)};}, dispose() {},
  }),1);
  const draw = (id, signal) => workers.draw(1,data(1),signal,async () => {
    started.push(id);
    await gate.promise;
    return {source:{}};
  });
  const first = draw(1);
  const controller = new AbortController();
  const cancelled = assert.rejects(draw(2,controller.signal),{name:'AbortError'});
  controller.abort();
  const last = draw(3);
  gate.resolve();
  await Promise.all([first,cancelled,last]);
  assert.deepEqual(started,[1,3]);
  workers.dispose();
});
