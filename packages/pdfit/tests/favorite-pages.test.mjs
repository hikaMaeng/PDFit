import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { favoriteInk, isFavoriteColor } from '../dist/common/protocol/favoritePages.js';
import { FavoritePages } from '../dist/front/model/favoritePages.js';
import { favoriteStops } from '../dist/front/components/ViewerToolbar/pageSliderScale.js';
import { createPostgresMetadataStore } from '../dist/server/postgres/index.js';
import { PDF_PAGE_REVISION_HEADER } from '../dist/common/protocol/pdf-page-edit/index.js';
import { schemaPool } from './fixtures/schemaPool.mjs';

test('favorite navigation skips the current page and never wraps', () => {
  const pages = [1, 3, 6, 8, 10];
  assert.equal(favoriteStops(pages, 1, 8).previous, undefined);
  assert.equal(favoriteStops(pages, 8, 8).next, undefined);
  assert.equal(favoriteStops(pages, 6, 8).previous, 3);
  assert.equal(favoriteStops(pages, 4, 8).next, 6);
  assert.deepEqual(favoriteStops([], 1, 1), { previous: undefined, next: undefined, marks: [] });
  assert.deepEqual(favoriteStops([1], 1, 1), { previous: undefined, next: undefined, marks: [{ value: 1, color: favoriteInk() }] });
});

test('a spread has one marker and moving skips both visible pages', () => {
  const pages = [1, 2, 3, 4, 6];
  assert.deepEqual(favoriteStops(pages, 3, 6, false),
    { previous: 2, next: 6, marks: [1, 2, 3].map(value => ({ value, color: favoriteInk() })) });
  assert.deepEqual(favoriteStops(pages, 2, 6, true),
    { previous: 1, next: 4, marks: [1, 2, 3, 4].map(value => ({ value, color: favoriteInk() })) });
});

test('one spread keeps both colors in page order and same-color marks merge', () => {
  const colors = { 1: 'red', 2: 'blue', 3: 'green', 4: 'green' };
  assert.deepEqual(favoriteStops([1, 2, 3, 4], 1, 4, false, colors).marks, [
    { value: 1, color: favoriteInk('red'), secondColor: favoriteInk('blue') },
    { value: 2, color: favoriteInk('green') },
  ]);
  assert.equal(favoriteStops([2], 1, 4, undefined, colors).marks[0].color, '#409cff');
  for (const invalid of [null, 'constructor', '#fff', {}, 'url(invalid)']) {
    assert.equal(isFavoriteColor(invalid), false);
    assert.equal(favoriteInk(invalid), favoriteInk('orange'));
  }
});

test('changing color preserves membership, handles a failed request and clears color on removal', async t => {
  const model = new FavoritePages('books', 'colors.pdf', 'rev1');
  const replies = [
    Response.json({ pages: [5], colors: {} }),
    Response.json({ pages: [5], colors: { 5: 'green' } }),
    new Response(null, { status: 409 }),
    Response.json({ pages: [], colors: {} }),
  ];
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.method === 'PUT') writes.push(JSON.parse(options.body));
    return replies.shift();
  });
  await model.refresh();
  await model.setColor(5, 'green');
  assert.deepEqual(model.pages, [5]);
  assert.equal(model.colors[5], 'green');
  await model.setColor(5, 'blue');
  assert.equal(model.failed, true);
  assert.equal(model.colors[5], 'green');
  await model.toggle(5);
  assert.deepEqual(model.colors, {});
  assert.deepEqual(writes, [{page: 5, favorite: true, color: 'green'}, {page: 5, favorite: true, color: 'blue'},
    {page: 5, favorite: false}]);
});

test('a delayed read cannot undo a toggle and a failed save preserves the last confirmed pages', async t => {
  const model = new FavoritePages('A/B', 'test file.pdf', 'rev1');
  let finish;
  const slow = new Promise(resolve => { finish = resolve; });
  const responses = [Response.json([5]), slow, Response.json([5, 1]), new Response(null, { status: 409 }), Response.json([5])];
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/viewer-state/A%2FB/test%20file.pdf/favorite-pages?colors=1');
    if (options.method === 'PUT') {
      assert.equal(options.headers[PDF_PAGE_REVISION_HEADER], 'rev1');
      writes.push(JSON.parse(options.body));
    }
    return responses.shift();
  });
  await model.refresh();
  const reading = model.refresh();
  await model.toggle(1);
  finish(Response.json([5]));
  await reading;
  assert.deepEqual(model.pages, [1, 5]);
  await model.toggle(1);
  assert.equal(model.failed, true);
  assert.deepEqual(model.pages, [1, 5]);
  await model.toggle(1);
  assert.equal(model.failed, false);
  assert.deepEqual(model.pages, [5]);
  assert.deepEqual(writes, [true, false, false].map(favorite => ({ page: 1, favorite })));
});

test('independent book and account favorites survive concurrent saves and delayed position writes',
  { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'pdfit-favorite-pages-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = await createPostgresMetadataStore(await schemaPool(t), root);
    const other = await createPostgresMetadataStore(await schemaPool(t), root);
    const key = ['books', 'one.pdf'];
    await Promise.all([2, 3, 2].map(page => store.setFavoritePage(...key, page, true)));
    await store.setRoboMinimized(...key, true);
    await store.setViewerState(...key, { page: 5, scale: 1, fitMode: 'width', viewMode: 'single',
      inverted: false, uiHidden: false, scrollTop: 0 });
    const original = await store.getFavoritePages(...key);
    assert.deepEqual(original.pages.sort(), [2, 3]);
    assert.deepEqual(original.colors, {});
    await Promise.all([store.setFavoritePage(...key, 2, true, 'green'), store.setFavoritePage(...key, 3, true, 'blue')]);
    assert.deepEqual((await store.getFavoritePages(...key)).colors, { 2: 'green', 3: 'blue' });
    await store.setFavoritePage(...key, 2, true, 'pink');
    const updated = await store.setFavoritePage(...key, 2, true);
    assert.deepEqual(updated.colors, { 2: 'pink', 3: 'blue' });
    assert.deepEqual(updated.pages.sort(), [2, 3]);
    assert.deepEqual(await other.getFavoritePages(...key), { pages: [], colors: {} });
    assert.deepEqual(await store.getFavoritePages('books', 'two.pdf'), { pages: [], colors: {} });
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await store.setFavoritePage(...key, 2, false), { pages: [3], colors: { 3: 'blue' } });
    }
    assert.deepEqual((await store.setFavoritePage(...key, 2, true)).colors, { 3: 'blue' });
    assert.equal((await store.getViewerState(...key)).page, 5);
    assert.equal((await store.getViewerState(...key)).roboMinimized, true);
  });
