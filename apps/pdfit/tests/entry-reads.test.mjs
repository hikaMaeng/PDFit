import assert from 'node:assert/strict';
import { test } from 'node:test';
import { entryRead } from '../src/front/pages/settings/entryReads.ts';

test('settings consume one pending or completed read per click and reload on direct entry', async () => {
  let calls = 0;
  const entry = entryRead(async () => ++calls);
  entry.select(true);
  assert.equal(calls, 1);
  assert.equal(await entry.take(), 1);
  entry.select(true);
  await Promise.resolve();
  assert.equal(await entry.take(), 2);
  assert.equal(await entry.take(), 3);
  entry.select(true);
  entry.select(false);
  assert.equal(await entry.take(), 5);
});

test('a failed entry read is visible and retry starts a new request', async () => {
  let calls = 0;
  const entry = entryRead(async () => {
    if (++calls === 1) throw new Error('offline');
    return calls;
  });
  entry.select(true);
  await assert.rejects(entry.take(), /offline/);
  assert.equal(await entry.take(), 2);
});
