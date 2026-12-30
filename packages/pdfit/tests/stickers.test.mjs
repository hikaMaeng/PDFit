import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { validStickerGeometry, parseTags } from '../dist/common/protocol/stickers/index.js';
import { limitStickerMove, placeSticker, transformSticker } from '../dist/front/annotation/sticker.js';
import { bookStickerGraphic } from '../dist/front/components/stickers/bookStickerGraphic.js';
import { createAnnotation } from '../dist/front/api/annotations.js';
import { sortedStickers, stickerTags, StickerPickerModel } from '../dist/front/model/stickers.js';
import { decodePng, readCatalog, stickerImage, uploadSticker } from '../dist/server/api/annotations/files.js';
import { createPostgresMetadataStore } from '../dist/server/postgres/index.js';
import { updatePdfPageEdit } from '../dist/server/postgres/pdfPageEdit.js';
import { schemaPool } from './fixtures/schemaPool.mjs';

const documentId = '/api/folders/Study/files/demo.pdf';
const sticker = { id: 'private-' + 'a'.repeat(64), width: 224, height: 112, tags: ['b'] };
const projection = { pageIndex: 1, left: -100, top: -200, scaleX: 2, scaleY: 2 };
const viewport = { x: 20, y: 70, width: 800, height: 700 };
const placed = () => placeSticker(documentId, 'sticker-' + randomUUID(), sticker, viewport,
  [{ projection, rect: { x: -80, y: -130, width: 1200, height: 1600 } }]).annotation;

test('book sticker badges match the clip digits and position, with no count while loading', async () => {
  const graphic = count => readFile(new URL(bookStickerGraphic(count)), 'utf8');
  assert.doesNotMatch(await graphic(undefined), /<rect/);
  for (let count = 0; count <= 10; count++) {
    const suffix = count === 10 ? '9-plus' : count;
    const clip = await readFile(new URL(`../dist/front/components/clips/assets/book-clip-${suffix}.svg`, import.meta.url), 'utf8');
    const svg = await graphic(count);
    const badge = image => image.slice(image.indexOf('<rect')).replace(/#[0-9a-f]{6}/gi, '#').trim();
    assert.match(svg, /viewBox="0 0 28 27"/);
    assert.match(svg, /<rect/);
    assert.equal(badge(svg), badge(clip));
  }
  assert.equal(bookStickerGraphic(100), bookStickerGraphic(10));
});

test('zoomed page uses viewport center, rotation preserves size, resize fixes the opposite corner', () => {
  const item = placed();
  assert.deepEqual(item.geometry, { x: 222, y: 261, width: 56, height: 28, angle: 0, stickerId: sticker.id });
  const rotated = transformSticker(item, 'rotate', { x: 250, y: 200 }, { x: 300, y: 275 });
  assert.equal(rotated.geometry.angle, 90);
  const sized = transformSticker(rotated, 'se', { x: 236, y: 303 }, { x: 208, y: 359 });
  assert.deepEqual(sized.geometry, { ...item.geometry, angle: 90, x: 180, y: 275, width: 112, height: 56 });
  assert.equal(transformSticker(sized, 'move', { x: 0, y: 0 }, { x: 6, y: 8 }).geometry.x, 186);
  assert.equal(placeSticker(documentId, 'id', sticker, viewport, []), null);
  assert.equal(validStickerGeometry(item.geometry), true);
  for (const patch of [{ angle: Infinity }, { stickerId: '../secret' }, { width: 0 }, { url: 'x' }])
    assert.equal(validStickerGeometry({ ...item.geometry, ...patch }), false);
});

test('sticker create works on LAN HTTP without crypto.randomUUID', async t => {
  const item = placed();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  t.after(() => Object.defineProperty(globalThis, 'crypto', descriptor));
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  } });
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(item));
  await createAnnotation(item);
  const [path, options] = fetch.mock.calls[0].arguments;
  assert.equal(path, '/api/annotations');
  const { operationId, ...sent } = JSON.parse(options.body);
  assert.match(operationId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(sent, item);
});

test('picker folds only when it covers the new sticker or its controls, without losing the filter', () => {
  const model = new StickerPickerModel();
  model.select('b');
  const { bounds } = placeSticker(documentId, 'id', sticker, viewport, [{ projection, rect: viewport }]);
  assert.deepEqual(bounds, { x: 364, y: 392, width: 112, height: 56 });
  model.picked(sticker.id, null, viewport);
  assert.equal(model.failed, true);
  assert.equal(model.collapsed, false);
  model.picked(sticker.id, bounds, { ...viewport, x: 500 });
  assert.equal(model.failed, false);
  assert.equal(model.collapsed, false);
  for (const popup of [viewport, { ...viewport, y: 460 }, { ...viewport, height: 300 }]) {
    model.picked(sticker.id, bounds, popup);
    assert.equal(model.collapsed, true);
    model.setCollapsed(false);
    assert.equal(model.filter, 'b');
  }
});

test('recent stickers keep three distinct placements across books, independent of filters', async t => {
  const storage = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else delete globalThis.window;
  });
  globalThis.window = { localStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  } };
  const items = [sticker, ...['b', 'c', 'd'].map(letter =>
    ({ ...sticker, id: 'public-' + letter.repeat(64), tags: [letter] }))];
  const api = { list: async () => ({ stickers: items, offline: false }) };
  const model = new StickerPickerModel(api);
  await model.refresh();
  assert.deepEqual(model.recent(), []);
  for (const item of items) model.picked(item.id, viewport);
  model.select('c');
  model.picked(items[1].id, viewport);
  model.picked(sticker.id, null);
  assert.deepEqual(model.visible(), [items[2]]);
  assert.deepEqual(model.recent(), [items[1], items[3], items[2]]);
  const reopened = new StickerPickerModel(api);
  await reopened.refresh();
  assert.deepEqual(reopened.recent(), model.recent());
  items.pop();
  await reopened.refresh();
  assert.deepEqual(reopened.recent(), [items[1], items[2]]);
  storage.set([...storage.keys()][0], '{');
  const invalid = new StickerPickerModel(api);
  await invalid.refresh();
  assert.deepEqual(invalid.recent(), []);
  globalThis.window.localStorage = null;
  invalid.picked(sticker.id, viewport);
  assert.deepEqual(invalid.recent(), [sticker]);
});

test('a quarter-turned page fits a wide sticker by its screen height', () => {
  const rotated = { ...projection, rotation: { a: 0, b: 1, c: -1, d: 0 } };
  const strip = { ...viewport, height: 80 };
  const { bounds, annotation } = placeSticker(documentId, 'id', sticker, viewport, [{ projection: rotated, rect: strip }]);
  assert.equal(bounds.height, 52);
  assert.equal(bounds.width, 26);
  assert.ok(bounds.y + bounds.height <= strip.y + strip.height);
  assert.equal(annotation.geometry.width, 2 * annotation.geometry.height);
});

test('a sticker grabbed in the margin keeps the pointer offset and its center on the original page', () => {
  const center = { x: 10, y: 90 }, start = { x: -20, y: 102 };
  const limit = end => limitStickerMove(center, start, end, { x: 200, y: 0 }, { x: 0, y: 100 });
  assert.deepEqual(limit(start), start);
  assert.deepEqual(limit({ x: 5, y: 85 }), { x: 5, y: 85 });
  assert.deepEqual(limit({ x: -120, y: 190 }), { x: -30, y: 112 });
  assert.deepEqual(limit({ x: 450, y: -120 }), { x: 170, y: 12 });
});

test('tag sort compares all tags consistently and places untagged stickers last', () => {
  assert.deepEqual(parseTags([' 리뷰 ', '리뷰', '체크']), ['리뷰', '체크']);
  assert.equal(parseTags(['a,b']), null);
  const items = [sticker, { ...sticker, tags: [] }, { ...sticker, tags: ['z', 'a'] }];
  assert.deepEqual(sortedStickers(items, 'en').map(row => row.tags), [['a', 'z'], ['b'], []]);
  assert.deepEqual(items[2].tags, ['z', 'a']);
});

test('one filter spans all tags and editor changes are staged until save', async () => {
  const shared = { ...sticker, id: 'public-' + 'b'.repeat(64), tags: ['b', 'c'] };
  const items = [sticker, shared, { ...sticker, tags: Array.from({ length: 20 }, (_, i) => 'tag' + i) }];
  const writes = [];
  const model = new StickerPickerModel({
    list: async () => ({ stickers: items, offline: false }),
    tag: async (...args) => writes.push(args),
    remove: async id => writes.push(id),
    upload: async (...args) => writes.push(args),
  });
  await model.refresh();
  assert.equal(model.visible().length, 3);
  assert.equal(stickerTags(items, 'en').length, 22);
  model.select('tag19');
  assert.deepEqual(model.visible(), [items[2]]);
  model.select('c');
  assert.deepEqual(model.visible(), [shared]);
  model.edit(shared, true);
  assert.equal(model.editor, null);
  model.edit(shared);
  model.editor.removeTag('b');
  model.editor.addTag('a');
  model.editor.setDraft('new');
  await model.save();
  assert.deepEqual(writes, [[shared.id, ['c', 'a', 'new']]]);
  assert.deepEqual(shared.tags, ['b', 'c']);
  model.edit();
  assert.equal(model.editor.addTag('a,b'), false);
  model.editor.addTag('b');
  const blob = new Blob(['png']);
  model.editor.image = blob;
  await model.save();
  assert.deepEqual(writes[1], [blob, ['b']]);
  assert.equal(model.filter, null);
  model.edit(sticker, true);
  model.back();
  assert.equal(writes.length, 2);
  model.edit(sticker, true);
  await model.save();
  assert.equal(writes[2], sticker.id);
});

test('only verified PNGs enter the catalog, alpha survives and private assets stay in the account', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'pdfit-sticker-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const roots = { source: path.join(root, 'source'), personal: path.join(root, 'account', 'stickers'), cache: path.join(root, 'cache') };
  const bytes = await sharp({ create: { width: 180, height: 90, channels: 4, background: '#cc448844' } }).png().toBuffer();
  await assert.rejects(decodePng(await sharp(bytes).jpeg().toBuffer()));
  await assert.rejects(decodePng(bytes.subarray(0, 32)));
  const id = await uploadSticker({ stickerRoots: roots, stickers: { register: async () => {} } }, bytes);
  assert.equal((await sharp(await readFile(path.join(roots.personal, id + '.png'))).metadata()).hasAlpha, true);
  assert.equal((await sharp(await stickerImage(roots, id, false)).raw().toBuffer())[3], 0x44);
  assert.equal((await sharp(await stickerImage(roots, id, true)).metadata()).width, 144);
  assert.equal(await stickerImage({ ...roots, personal: path.join(root, 'other') }, id, false), null);
  assert.equal(await stickerImage(roots, '../catalog.json', false), null);
  await mkdir(roots.source);
  const key = 'public-' + createHash('sha256').update(bytes).digest('hex');
  const item = { id: key, width: 180, height: 90, tags: ['test'] };
  const bundle = stickers => Buffer.from(JSON.stringify({ stickers, version: 1 }));
  assert.throws(() => readCatalog(bundle([sticker])));
  assert.throws(() => readCatalog(bundle([item, item])));
  await writeFile(path.join(roots.source, 'catalog.json'), bundle([item]));
  await writeFile(path.join(roots.source, key + '.png'), bytes);
  const saved = await stickerImage(roots, key, false);
  await rm(roots.source, { recursive: true });
  assert.deepEqual(await stickerImage(roots, key, false), saved);
});

test('PostgreSQL groups placements by sticker and remaps pages without copying pixels', { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async t => {
  const pool = await schemaPool(t);
  const store = await createPostgresMetadataStore(pool);
  const book = { folder: 'Study', filename: 'demo.pdf', size: 100, modified_at: new Date().toISOString() };
  await store.syncBooks([book]);
  await store.stickers.register(sticker);
  assert.deepEqual((await store.stickers.list([]))[0].tags, ['b']);
  const common = { ...sticker, id: 'public-' + 'b'.repeat(64) };
  await store.stickers.register(common);
  assert.equal(await store.stickers.remove(common.id), false);
  await store.stickers.tag(sticker.id, ['review']);
  const first = await store.createAnnotation(placed());
  const second = await store.createAnnotation(placed());
  await store.createAnnotation({ ...placed(), pageIndex: 3 });
  assert.equal(await store.annotationDocumentId(first.id), documentId);
  assert.deepEqual((await store.stickers.list([]))[0].tags, ['review']);
  assert.deepEqual(await store.stickers.counts([documentId]), [{ documentId, count: 3 }]);
  assert.deepEqual(await store.stickers.pages(documentId), [{ ...sticker, tags: ['review'], pages: [2, 4], count: 3 }]);
  assert.equal(await store.stickers.remove(sticker.id), true);
  assert.deepEqual(await store.stickers.list([common]), [common]);
  assert.deepEqual(await store.stickers.pages(documentId), [{ ...sticker, tags: ['review'], pages: [2, 4], count: 3 }]);
  await store.stickers.register({ ...sticker, tags: [] });
  assert.deepEqual((await store.stickers.list([]))[0].tags, ['review']);
  await store.updateAnnotation(first.id, { ...first, geometry: { ...first.geometry, angle: 37 } });
  await store.deleteAnnotation(second.id);
  const client = await pool.connect();
  try {
    for (const change of [
      { page: 2, operation: 'right', pageCount: 4, rotationBasis: { width: 600, height: 800 } },
      { page: 1, operation: 'insert-before', pageCount: 5 },
      { page: 5, operation: 'delete', pageCount: 4 },
    ]) {
      await client.query('BEGIN');
      await updatePdfPageEdit(client, book, { size: book.size, modifiedAt: book.modified_at }, change);
      await client.query('COMMIT');
    }
  } finally { client.release(); }
  const [item] = await store.listAnnotations(documentId);
  assert.equal(item.geometry.angle, 127);
  assert.equal(item.geometry.width, 56);
  assert.equal(item.geometry.x, 497);
  assert.deepEqual((await store.stickers.pages(documentId))[0].pages, [3]);
  await store.relocateBook('Study', 'demo.pdf', 'Moved', { name: 'updated.pdf', size: book.size, modifiedAt: book.modified_at });
  const moved = '/api/folders/Moved/files/updated.pdf';
  assert.deepEqual((await store.stickers.pages(moved))[0].pages, [3]);
  await store.purgeFile('Moved', 'updated.pdf');
  assert.deepEqual(await store.stickers.counts([moved]), []);
  assert.deepEqual(await store.stickers.counts([documentId]), []);
});
