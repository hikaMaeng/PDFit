import assert from 'node:assert/strict';
import test from 'node:test';
import { ReadingPosition } from '../dist/front/model/readingPosition.js';
import { ViewerNavigationModel } from '../dist/front/model/viewerNavigationModel.js';
import { viewerStateApi } from '../dist/front/api/viewerState.js';

test('two devices resume forward and backward without sending an idle page on close', async () => {
  const writes = [];
  let saved = { page: 1 };
  const store = { read: async () => saved, save: async state => { writes.push(state.page); saved = state; } };
  const a = new ReadingPosition(store, saved);
  const b = new ReadingPosition(store, saved);
  a.report(saved);
  b.report(saved);
  a.report({ page: 7 });
  a.report({ page: 13 });
  a.backgroundFlush();
  await a.flush();
  const moved = [];
  await b.resume(page => { moved.push(page); b.report({ page }); });
  await b.flush();
  b.report({ page: 1 });
  await b.flush();
  await a.flush();
  await a.resume(page => { moved.push(page); a.report({ page }); });
  await a.flush();
  assert.deepEqual(moved, [13, 1]);
  assert.deepEqual(writes, [13, 1]);
});

test('a late resume cannot override a local turn, an explicit link or a hidden reader', async () => {
  for (const interrupt of [p => p.report({ page: 3 }), p => p.navigate(8), p => p.cancelRead()]) {
    const read = Promise.withResolvers();
    const p = new ReadingPosition({ read: () => read.promise, save: async () => {} }, { page: 2 });
    p.report({ page: 2 });
    const moved = [];
    const resuming = p.resume(page => moved.push(page));
    interrupt(p);
    read.resolve({ page: 9 });
    await resuming;
    await p.flush();
    assert.deepEqual(moved, []);
  }
});

test('failed load does not reset the book and failed writes can be retried', async () => {
  const writes = [];
  const p = new ReadingPosition({ read: async () => null, save: async state => {
    writes.push(state.page);
    if (writes.length === 1) throw Error('offline');
  } }, null);
  p.report({ page: 1 });
  p.report({ page: 1, scale: 1.5 });
  await p.flush();
  assert.deepEqual(writes, []);
  await assert.rejects(p.report({ page: 6 }, true), /offline/);
  await p.flush();
  assert.deepEqual(writes, [6, 6]);
});

test('only the final page is sent a second after turning stops, even during polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  let reads = 0;
  const p = new ReadingPosition({
    read: async () => { reads++; return { page: 1 }; },
    save: async state => writes.push(state),
  }, null);
  p.report({ page: 1 });
  for (let page = 2; page <= 1001; page++) {
    p.report({ page });
    t.mock.timers.tick(20);
  }
  await p.resume(() => assert.fail('poll interrupted the local turn'));
  assert.equal(reads, 0);
  t.mock.timers.tick(979);
  p.report({ page: 1001, scale: 1.2 });
  assert.deepEqual(writes, []);
  t.mock.timers.tick(1);
  assert.deepEqual(writes, [{ page: 1001, scale: 1.2 }]);
  await p.flush();
  p.report({ page: 1001, scale: 1.5 });
  t.mock.timers.tick(1000);
  await p.flush();
  assert.equal(writes.length, 1);
});

test('returning to the saved page cancels the timer and closing flushes a change only once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const p = new ReadingPosition({ read: async () => null, save: async state => writes.push(state.page) }, { page: 7 });
  p.report({ page: 8 });
  t.mock.timers.tick(999);
  p.report({ page: 7 });
  t.mock.timers.tick(1000);
  await p.flush();
  assert.deepEqual(writes, []);
  p.report({ page: 3 });
  p.report({ page: 2 });
  p.backgroundFlush();
  p.backgroundFlush();
  assert.deepEqual(writes, [2]);
  await p.flush();
  t.mock.timers.tick(1000);
  assert.deepEqual(writes, [2]);
});

test('closing after turning back accounts for a write still in flight', async () => {
  const writes = [];
  const block = Promise.withResolvers();
  const p = new ReadingPosition({ read: async () => null, save: state => {
    writes.push(state.page);
    return block.promise;
  } }, { page: 1 });
  p.report({ page: 2 });
  const first = p.flush();
  p.report({ page: 1 });
  const closing = p.flush();
  block.resolve();
  await Promise.all([first, closing]);
  await p.flush();
  assert.deepEqual(writes, [2, 1]);
});

test('repeated requests to the same numbered page are distinct navigations', () => {
  const nav = new ViewerNavigationModel();
  nav.requestPage(17);
  nav.requestPage(null);
  nav.requestPage(17);
  assert.equal(nav.getSnapshot(), 2);
});

test('reopening waits for pending writes to that book only, retaining the revision and keepalive', async t => {
  const block = Promise.withResolvers();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init });
    if (init.method === 'PUT') await block.promise;
    return Response.json({ page: 4 });
  });
  const put = viewerStateApi.save('A/B', 'same.pdf', { page: 4 }, null, 'revision-1');
  const get = viewerStateApi.get('A/B', 'same.pdf');
  await viewerStateApi.get('other', 'same.pdf');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.keepalive, true);
  assert.ok(Object.values(calls[0].init.headers).includes('revision-1'));
  assert.match(calls[1].url, /other/);
  block.resolve();
  await put;
  assert.equal((await get).page, 4);
  assert.equal(calls[2].url, '/api/viewer-state/A%2FB/same.pdf');
  assert.equal(calls[2].init.cache, 'no-store');
});

test('a visible reader checks again after failure without overlapping slow requests', async () => {
  let calls = 0;
  const blocked = Promise.withResolvers();
  const p = new ReadingPosition({
    read: () => ++calls === 1 ? blocked.promise : Promise.resolve({ page: 3 }),
    save: async () => {},
  }, { page: 2 });
  p.report({ page: 2 });
  const moved = [];
  const check = () => p.resume(page => moved.push(page));
  const first = check();
  await check();
  assert.equal(calls, 1);
  blocked.reject(Error('network'));
  await first;
  await check();
  assert.deepEqual(moved, [3]);
});
