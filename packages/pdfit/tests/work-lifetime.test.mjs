import { inTransaction } from '../dist/server/postgres/transaction.js';
import { KeyedWork } from '../dist/server/services/keyedWork.js';
import { writeEventFrame } from '../dist/server/services/eventStream.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { TaskWorkerPool } from '../dist/server/tasks/taskWorkerPool.js';
import { TaskScheduler } from '../dist/server/tasks/taskScheduler.js';

function delayedWorker() {
  const requested = Promise.withResolvers();
  const exit = Promise.withResolvers();
  const worker = Object.assign(new EventEmitter(), {
    postMessage() {},
    terminate() { requested.resolve(); return exit.promise; },
  });
  return { requested, exit, pool: new TaskWorkerPool({ size: 1, createWorker: () => worker }) };
}

for (const reason of ['close', 'timeout']) {
  test('hold the worker slot through ' + reason + ' until exit', { timeout: 3000 }, async () => {
    const { pool, requested, exit } = delayedWorker();
    const task = pool.run({ id: 'a', timeoutMs: reason === 'timeout' ? 5 : 1000 });
    if (reason === 'timeout') await requested.promise;
    const free = pool.idleSlots;
    let closed = false;
    const closing = pool.close().then(() => { closed = true; });
    await requested.promise;
    await tick();
    const early = closed;
    exit.resolve(0);
    await closing;
    assert.equal((await task).error.code, reason === 'timeout' ? 'timeout' : 'worker-exit');
    assert.equal(early, false);
    assert.equal(free, 0);
  });
}

test('a plan finishing after stop cannot refill the queue', async () => {
  const scheduler = new TaskScheduler({ concurrency: 1, intervalMs: 60000 });
  const plan = Promise.withResolvers();
  scheduler.register({ type: 'late', script: 'fake', plan: () => plan.promise });
  const pending = scheduler.planNow();
  const closing = scheduler.stop();
  plan.resolve([{ key: 'late', payload: null }]);
  await Promise.all([pending, closing]);
  assert.equal(scheduler.status().pending, 0);
  assert.equal(scheduler.submit('late', { key: 'again', payload: null }), 'unknown-type');
});

test('capacity and continuation faults do not strand other tasks', { timeout: 2000 }, async () => {
  const seen = [];
  const logs = [];
  const runner = { size: 1, idleSlots: 1, async run(task) {
    this.idleSlots--;
    seen.push(task.key);
    await tick();
    this.idleSlots++;
    return { ok: true, durationMs: 1 };
  } };
  const scheduler = new TaskScheduler({ runner, concurrency: 1, intervalMs: 60000, initialDelayMs: 60000,
    log: message => logs.push(message) });
  scheduler.register({ type: 'fault', script: 'fake', plan: async () => [],
    continuation() { throw Error('continuation fault'); }, onCapacity() { throw Error('capacity fault'); } });
  scheduler.start();
  for (const key of ['one', 'two']) scheduler.submit('fault', { key, payload: null });
  await scheduler.whenIdle();
  await scheduler.stop();
  assert.deepEqual(seen, ['one', 'two']);
  for (const mark of ['capacity fault', 'continuation fault']) assert.ok(logs.some(log => log.includes(mark)));
});

test('rollback failure destroys the connection without hiding the original failure', async () => {
  const releases = [];
  const failure = new Error('original');
  const db = { connect: async () => ({
    query: async sql => { if (sql === 'ROLLBACK') throw new Error('lost connection'); },
    release: broken => releases.push(broken),
  }) };
  await assert.rejects(inTransaction(db, async () => { throw failure; }), error => error === failure);
  assert.deepEqual(releases, [true]);
});

test('a failed job releases only its key and leaves no stale lock', async () => {
  const queue = new KeyedWork();
  const wait = Promise.withResolvers();
  const seen = [];
  const first = queue.run('a', () => wait.promise);
  const second = queue.run('a', async () => seen.push('next'));
  await queue.run('b', async () => seen.push('independent'));
  assert.deepEqual(seen, ['independent']);
  wait.reject(new Error('failed'));
  await assert.rejects(first, /failed/);
  await second;
  assert.deepEqual(seen, ['independent', 'next']);
});

test('slow event consumers disconnect before accepting more frames', () => {
  const response = { writableLength: 3 * 1024 * 1024, destroy() { this.destroyed = true; } };
  assert.equal(writeEventFrame(response, 'ignored'), false);
  assert.equal(response.destroyed, true);
});
