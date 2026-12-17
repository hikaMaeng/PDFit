import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import pg from 'pg';
import { adjustClip } from '../dist/front/components/PdfGpuViewer/clipGeometry.js';
import { BookmarkModel } from '../dist/front/model/bookmarkModel.js';
import { validBookmarkUpdate } from '../dist/server/api/bookmarks/index.js';
import { pageRevisionMetadata } from '../dist/server/pdf-page-edit/metadata.js';
import { PostgresMetadataStore } from '../dist/server/postgres/index.js';

const page = { width: 300, height: 400 };
const rect = { x: 10, y: 20, width: 100, height: 50 };

test('dragging stays on the page and fixes the opposite corner', () => {
  const tiny = { x: 295, y: 395, width: 5, height: 5 };
  assert.deepEqual(adjustClip(tiny, 'se', 50, 50, page), tiny);
  assert.deepEqual(adjustClip(rect, 'move', -50, 500, page), { ...rect, x: 0, y: 350 });
  assert.deepEqual(adjustClip(rect, 'nw', -30, -10, page), { x: 0, y: 10, width: 110, height: 60 });
  assert.deepEqual(adjustClip(rect, 'ne', 50, 100, page), { x: 10, y: 62, width: 150, height: 8 });
  assert.deepEqual(adjustClip(rect, 'sw', 100, -50, page), { x: 102, y: 20, width: 8, height: 8 });
  assert.deepEqual(adjustClip(rect, 'se', 500, 500, page), { x: 10, y: 20, width: 290, height: 380 });
});

test('editing a clip keeps card order', () => {
  const model = new BookmarkModel();
  model.replace([{ id: 'a' }, { id: 'b' }]);
  model.upsert({ id: 'a', comment: 'edited' });
  assert.deepEqual(model.getAll().map(x => x.id), ['a', 'b']);
});

test('replacing a capture needs image data and both rectangles', () => {
  const capture = { rect, previousRect: rect, pageIndex: 0, imageBase64: 'AA==', imageMimeType: 'image/png' };
  assert.ok(validBookmarkUpdate({ capture }));
  for (const change of [{ rect: null }, { previousRect: undefined }, { pageIndex: -1 }, { imageBase64: '' },
    { rect: { ...rect, x: -1 } }, { previousRect: { ...rect, height: 0 } }, { imageMimeType: 'text/html' }]) {
    assert.equal(validBookmarkUpdate({ capture: { ...capture, ...change } }), false);
  }
  assert.equal(validBookmarkUpdate({ capture, comment: 'mixed patch' }), false);
  assert.ok(validBookmarkUpdate({ fillColor: null, comment: null }));
});

test('only a recapture needs the current PDF revision', async () => {
  const clip = { id: '1', folder: 'f', filename: 'book.pdf' };
  const writes = [];
  const store = pageRevisionMetadata({
    getBookmark: async () => clip,
    updateBookmark: async (_id, patch) => { writes.push(patch); return clip; },
  }, {
    write: async (book, revision, work) => {
      assert.deepEqual(book, { folder: 'f', filename: 'book.pdf' });
      if (revision !== 'latest') throw new Error('stale PDF');
      return work();
    },
  }, { get: () => 'earlier' });
  await assert.rejects(store.updateBookmark('1', { capture: { rect } }), /stale PDF/);
  await store.updateBookmark('1', { comment: 'unchanged page' });
  assert.deepEqual(writes, [{ comment: 'unchanged page' }]);
});

const connectionString = process.env.PDFIT_TEST_DATABASE_URL;
test('recapture replaces pixels under the same ID and rejects stale edits and OCR', { skip: !connectionString }, async () => {
  const schema = 'clip_edit_' + randomUUID().replaceAll('-', '');
  const root = await mkdtemp(path.join(tmpdir(), 'clip-edit-'));
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  const store = new PostgresMetadataStore(pool, root);
  const image = async (width) => (await sharp({ create: { width, height: 50, channels: 3, background: '#456789' } }).png().toBuffer()).toString('base64');
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    await store.ensureSchema();
    const original = await store.createBookmark('Test', 'fixture.pdf', {
      pageIndex: 0, rect, borderColor: '#234567', fillColor: '#345678', fillOpacity: 0.35,
      comment: 'retain', imageMimeType: 'image/png', imageBase64: await image(100),
    });
    const ocr = { status: 'done', text: 'before', source: 'text-layer', error: null };
    await store.setBookmarkOcr(original.id, ocr);
    const capture = { pageIndex: 0, previousRect: rect, rect: { ...rect, width: 130, x: 30 },
      imageMimeType: 'image/png', imageBase64: await image(130) };
    const saved = await store.updateBookmark(original.id, { capture });
    for (const key of ['id', 'createdAt', 'pageIndex', 'borderColor', 'fillColor', 'fillOpacity', 'comment']) {
      assert.equal(saved[key], original[key]);
    }
    assert.deepEqual(saved.rect, capture.rect);
    assert.notEqual(saved.imageUrl, original.imageUrl);
    assert.equal(saved.ocr, null);
    const bytes = await readFile(path.join(root, saved.imageUrl.slice('/api/bookmark-assets/'.length)));
    assert.equal((await sharp(bytes).metadata()).width, 130);
    assert.equal(await store.setBookmarkOcr(saved.id, ocr, original.imageUrl), false);
    assert.equal(await store.setBookmarkOcr(saved.id, { ...ocr, text: 'after' }, saved.imageUrl), true);
    assert.equal(await store.updateBookmark(saved.id, { capture }), null);
    assert.equal((await store.getBookmark(saved.id)).ocr.text, 'after');
    await store.updateBookmark(saved.id, { fillColor: null });
    const unfilled = await store.getBookmark(saved.id);
    assert.equal(unfilled.fillColor, null);
    for (const key of ['borderColor', 'comment', 'rect', 'imageUrl', 'fillOpacity']) {
      assert.deepEqual(unfilled[key], saved[key]);
    }
    assert.equal(unfilled.ocr.text, 'after');
    const refilled = await store.updateBookmark(saved.id, { fillColor: '#22c55e' });
    assert.equal(refilled.fillColor, '#22c55e');
    assert.equal(refilled.fillOpacity, 0.35);
    assert.equal((await store.listBookmarks('Test', 'fixture.pdf')).length, 1);
    assert.deepEqual((await pool.query('SELECT image_path FROM pdf_page_edit_clip_gc')).rows,
      [{ image_path: original.id + '/capture.jpg' }]);
  } finally {
    await pool.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
    await rm(root, { recursive: true, force: true });
  }
});
