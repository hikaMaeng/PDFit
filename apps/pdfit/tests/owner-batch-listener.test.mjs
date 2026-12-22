import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { listenForOwnerBatch } from '../dist/server/runtime/ownerBatchListener.js';

test('failed LISTEN and duplicate disconnect signals recover one subscription', async t => {
  const connections = [];
  const releases = [];
  let wakes = 0;
  const pool = { connect: async () => {
    const client = new EventEmitter();
    const index = connections.push(client);
    client.query = async sql => {
      assert.equal(sql, 'LISTEN pdfit_owner_batch');
      if (index === 1) throw new Error('unavailable');
    };
    client.release = broken => releases.push([index, broken]);
    return client;
  } };
  const stop = listenForOwnerBatch(pool, () => wakes++, 1);
  t.after(stop);
  for (let i = 0; wakes === 0 && i < 100; i++) await delay(5);
  assert.equal(wakes, 1);
  connections[1].emit('error', new Error('disconnected'));
  connections[1].emit('end');
  for (let i = 0; wakes === 1 && i < 100; i++) await delay(5);
  assert.equal(wakes, 2);
  for (const client of connections) client.emit('notification', { channel: 'pdfit_owner_batch' });
  assert.equal(wakes, 3);
  stop();
  await delay(5);
  assert.equal(connections.length, 3);
  assert.deepEqual(releases, [[1, true], [2, true], [3, true]]);
});
