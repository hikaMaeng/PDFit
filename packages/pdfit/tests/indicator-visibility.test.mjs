import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IndicatorVisibility } from '../dist/front/model/indicatorVisibility.js';
import { viewerStateApi } from '../dist/front/api/viewerState.js';
import { createPostgresMetadataStore } from '../dist/server/postgres/index.js';
import { schemaPool } from './fixtures/schemaPool.mjs';

test('the eye updates both controls immediately and reopens after the last queued save', async t => {
  const first = Promise.withResolvers();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.method !== 'PUT') {
      calls.push('read');
      return Response.json({ page: 1, showIndicators: true });
    }
    assert.equal(url, '/api/viewer-state/A%2FB/a%20b.pdf/indicators');
    assert.equal(init.keepalive, true);
    calls.push(JSON.parse(init.body));
    if (calls.length === 1) await first.promise;
    return new Response(null, { status: 204 });
  });
  const model = new IndicatorVisibility(undefined, visible => viewerStateApi.saveIndicators('A/B', 'a b.pdf', visible));
  const slider = [], scrollbar = [];
  model.subscribe(() => slider.push(model.visible));
  model.subscribe(() => scrollbar.push(model.visible));
  const off = model.toggle();
  const on = model.toggle();
  const reopened = viewerStateApi.get('A/B', 'a b.pdf');
  assert.deepEqual(slider, [false, true]);
  assert.deepEqual(scrollbar, slider);
  assert.deepEqual(calls, [{ visible: false }]);
  first.resolve();
  await Promise.all([off, on, reopened]);
  assert.deepEqual(calls, [{ visible: false }, { visible: true }, 'read']);
});

test('a failed toggle returns to the last successful setting', async () => {
  let attempts = 0;
  const model = new IndicatorVisibility(false, async () => {
    if (++attempts === 2) throw new Error('save failed');
  });
  await Promise.all([model.toggle(), model.toggle()]);
  assert.equal(model.visible, true);
  assert.equal(model.failed, true);
  await model.toggle();
  assert.equal(model.visible, false);
  assert.equal(model.failed, false);
});

test('indicator visibility belongs to one account and book and survives position and favorite saves',
  { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'pdfit-indicators-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = await createPostgresMetadataStore(await schemaPool(t), root);
    const other = await createPostgresMetadataStore(await schemaPool(t), root);
    const key = ['A', 'book.pdf'];
    const position = { page: 18, scale: 1, viewMode: 'single', fitMode: 'width', inverted: true, scrollTop: 3 };
    await store.setShowIndicators(...key, false);
    assert.equal((await store.getViewerState(...key)).showIndicators, false);
    await store.setViewerState(...key, position);
    await store.setFavoritePage(...key, 2, true, 'pink');
    await store.setRoboMinimized(...key, true);
    await other.setViewerState(...key, position);
    await store.setViewerState('B', key[1], position);
    await store.setViewerState(key[0], 'other.pdf', position);
    assert.equal((await other.getViewerState(...key)).showIndicators, true);
    assert.equal((await store.getViewerState('B', key[1])).showIndicators, true);
    assert.equal((await store.getViewerState(key[0], 'other.pdf')).showIndicators, true);
    assert.deepEqual(await store.getViewerState(...key), { ...position, roboMinimized: true, showIndicators: false });
    await store.setShowIndicators(...key, true);
    assert.deepEqual(await store.getViewerState(...key), { ...position, roboMinimized: true, showIndicators: true });
    assert.deepEqual((await store.getFavoritePages(...key)).colors, { 2: 'pink' });
  });
