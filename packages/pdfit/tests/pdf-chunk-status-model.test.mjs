import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChunkStatusModel } from '../dist/front/model/chunkStatusModel.js';
import { chunkStatusApi } from '../dist/front/api/chunkStatus.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const book = { folder: '책/DB', filename: '1 & 2.pdf' };

test('the cover and row share a read, bounded batches retain input order and never submit jobs', async () => {
  const reads = [];
  const model = new ChunkStatusModel({
    read: async books => { reads.push(books.length); return books.map(b => b === book ? 'ready' : 'missing'); },
    start: assert.fail,
  });
  const books = [book, ...Array.from({ length: 400 }, (_, i) => ({ ...book, filename: i + '.pdf' }))];
  const stop = [...books, { ...book }].map(item => model.subscribe(item, () => {}));
  await tick();
  assert.deepEqual(reads, [200, 200, 1]);
  assert.equal(model.state(book), 'ready');
  assert.equal(model.state(books[200]), 'missing');
  await model.activate(book);
  stop.forEach(unsubscribe => unsubscribe());
  model.refresh();
  await tick();
  assert.equal(reads.length, 3);
});

test('a delayed read cannot undo a click, switching views shares the command, completion is read-only', async () => {
  let finishRead, finishStart, count = 0;
  const model = new ChunkStatusModel({
    read: async () => {
      if (++count === 1) return ['missing'];
      if (count === 2) return new Promise(resolve => { finishRead = resolve; });
      return ['ready'];
    },
    start: () => new Promise(resolve => { assert.equal(finishStart, undefined); finishStart = resolve; }),
  });
  const unsubscribe = model.subscribe(book, () => {});
  await tick();
  model.refresh();
  await tick();
  const first = model.activate(book);
  unsubscribe();
  const stop = model.subscribe({ ...book }, () => {});
  await model.activate(book);
  finishRead(['missing']);
  await tick();
  assert.equal(model.state(book), 'pending');
  finishStart('pending');
  await first;
  await tick();
  assert.equal(model.state(book), 'ready');
  await model.activate(book);
  stop();
});

test('status errors only retry the read, job failures retry the command, unrelated entries stay quiet', async () => {
  let reads = 0, commands = 0, otherChanges = 0;
  const model = new ChunkStatusModel({
    read: async books => {
      if (!reads++) throw new Error('offline');
      return books.map(b => b === book ? 'missing' : 'unsupported');
    },
    start: async () => { if (!commands++) throw new Error('full'); return 'ready'; },
  });
  const stop = model.subscribe(book, () => {});
  await tick();
  assert.equal(model.state(book), 'unavailable');
  const other = { ...book, filename: 'other.pdf' };
  const detach = model.subscribe(other, () => otherChanges++);
  await model.activate(book);
  await tick();
  await model.activate(other);
  assert.equal(commands, 0);
  await model.activate(book);
  assert.equal(model.state(book), 'failed');
  await model.activate(book);
  assert.equal(model.state(book), 'ready');
  assert.equal(commands, 2);
  assert.equal(otherChanges, 1);
  stop();
  detach();
});

test('batch status and explicit start use separate account-scoped folder routes', async t => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    urls.push([url, options.method, JSON.parse(options.body)]);
    return Response.json(url.endsWith('/chunk-status') ? { states: ['missing'] } : { state: 'pending' });
  });
  assert.deepEqual(await chunkStatusApi.read([book]), ['missing']);
  assert.equal(await chunkStatusApi.start(book), 'pending');
  assert.deepEqual(urls, [
    ['/api/folders/chunk-status', 'POST', { books: [book] }],
    ['/api/folders/%EC%B1%85%2FDB/files/1%20%26%202.pdf/chunks', 'POST', {}],
  ]);
});
