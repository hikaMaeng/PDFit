import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { PageEditModel } from '../dist/front/components/page-edit/model.js';
import { bookstoreLinksModel } from '../dist/front/components/bookstore-links/model.js';
import { freeDriveLibrary } from '../dist/front/model/freeDriveModel.js';
import { BookStickers, watchStickers } from '../dist/front/model/stickers.js';
import { stickersApi } from '../dist/front/api/stickers.js';
import { getOcrScanModel } from '../dist/front/model/ocrScanModel.js';

function temporary(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
}

test('page edit draft changes leave the overlay snapshot unchanged', () => {
  const model = new PageEditModel('/book');
  const changes = [];
  model.subscribe(() => changes.push(model.getSaving()));
  model.open(1, 3, 'insert-after');
  model.setInsertion('insert-before');
  model.setImage(new File(['img'], 'p.png', { type: 'image/png' }));
  assert.deepEqual(changes, [false, false, false]);
  assert.equal(model.draft.operation, 'insert-before');
  assert.equal(model.draft.image.name, 'p.png');
  model.progress = { page: 1, operation: 'insert-before', started: 0, stage: 'sending' };
  assert.equal(model.getSaving(), true);
});

test('bookstore polling preserves an unchanged snapshot and continues to completion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const pending = { matches: {}, polling: true, cleared: [] };
  const ready = { ...pending, matches: { yes24: null, kyobo: null }, polling: false };
  t.mock.method(globalThis, 'fetch', async () => Response.json(++reads < 3 ? pending : ready));
  const url = '/unit/bookstore';
  let changes = 0;
  const stop = bookstoreLinksModel.subscribe(url, () => changes++);
  t.after(stop);
  await flush();
  const first = bookstoreLinksModel.get(url);
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(reads, 2);
  assert.equal(changes, 1);
  assert.equal(bookstoreLinksModel.get(url), first);
  t.mock.timers.tick(2000);
  await flush();
  assert.deepEqual(bookstoreLinksModel.get(url), ready);
  assert.equal(changes, 2);
  t.mock.timers.tick(10000);
  assert.equal(reads, 3);
  bookstoreLinksModel.refreshVisible();
  await flush();
  assert.equal(reads, 4);
  assert.equal(changes, 2);
  stop();
  bookstoreLinksModel.refreshVisible();
  await flush();
  assert.equal(reads, 4);
});

test('OCR skips hidden polling, catches up once, and cancels after last unsubscribe', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const page = Object.assign(new EventTarget(), { hidden: false });
  temporary(t, 'document', page);
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('/api/ocr/scan/pages')) return Response.json({ pages: [], blankPages: [] });
    reads++;
    return Response.json({ job: null });
  });
  const model = getOcrScanModel('render', 'hidden.pdf', '1');
  const stop = model.subscribe(() => {});
  await flush();
  assert.equal(reads, 1);
  page.hidden = true;
  page.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(60000);
  assert.equal(reads, 1);
  page.hidden = false;
  page.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(1);
  await flush();
  assert.equal(reads, 2);
  stop();
  t.mock.timers.tick(60000);
  assert.equal(reads, 2);
});

test('Drive keeps the other account and its mount list stable across updates', async t => {
  const id = n => '00000000-0000-4000-8000-00000000000' + n;
  const accounts = [1, 2].map(n => ({ id: id(n), email: n + '@example.org' }));
  const mounts = accounts.map((account, i) => ({ accountId: account.id, id: id(i+3), name: 'A', folders: [] }));
  t.mock.method(globalThis, 'fetch', async () => Response.json({ accounts, mounts }));
  await freeDriveLibrary.load();
  const before = freeDriveLibrary.state;
  const first = freeDriveLibrary.mountsFor(id(1));
  const second = freeDriveLibrary.mountsFor(id(2));
  assert.equal(second.length, 1);
  const version = freeDriveLibrary.events.version();
  await freeDriveLibrary.load();
  assert.equal(freeDriveLibrary.state, before);
  assert.equal(freeDriveLibrary.events.version(), version);
  mounts[0].name = 'B';
  await freeDriveLibrary.load();
  assert.equal(freeDriveLibrary.state.accounts, before.accounts);
  assert.notEqual(freeDriveLibrary.mountsFor(id(1)), first);
  assert.equal(freeDriveLibrary.mountsFor(id(2)), second);
  mounts.pop();
  await freeDriveLibrary.load();
  assert.equal(freeDriveLibrary.mountsFor(id(2)).length, 0);
});

test('sticker badges reuse mounted-window counts and ignore identical focus refreshes', async t => {
  temporary(t, 'window', new EventTarget());
  temporary(t, 'BroadcastChannel', undefined);
  let calls = 0, count = 2;
  t.mock.method(stickersApi, 'counts', async ids => {
    calls++;
    return ids.map(documentId => ({ documentId, count }));
  });
  const keep = watchStickers(new BookStickers('a'));
  const first = watchStickers(new BookStickers('b'));
  await flush();
  first();
  const book = new BookStickers('b');
  const stop = watchStickers(book);
  await flush();
  assert.equal(book.count, 2);
  assert.equal(calls, 1);
  const version = book.snapshot();
  window.dispatchEvent(new Event('focus'));
  await flush();
  assert.equal(book.snapshot(), version);
  count = 3;
  window.dispatchEvent(new Event('focus'));
  await flush();
  assert.equal(book.count, 3);
  assert.equal(book.snapshot(), version + 1);
  stop();
  keep();
});
