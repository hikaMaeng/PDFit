import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { getPopupFontSizePreference } from '../dist/front/model/viewerPopupFontSize.js';
import { viewerPopupBookKey } from '../dist/front/model/viewerPopupGeometry.js';

let storage;

beforeEach(() => {
  storage = new Map();
  globalThis.window = Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  });
});

afterEach(() => { delete globalThis.window; });

test('one-pixel steps persist separately for each book and popup', () => {
  const book = viewerPopupBookKey({ folder: 'library', filename: 'book.pdf' });
  const otherBook = viewerPopupBookKey({ folder: 'archive', filename: 'book.pdf' });
  const comments = getPopupFontSizePreference(book, 'comments');
  const clipMemo = getPopupFontSizePreference(book, 'clip-comment');
  const ocr = getPopupFontSizePreference(book, 'ocr');
  const translation = getPopupFontSizePreference(book, 'translation');
  const bot = getPopupFontSizePreference(book, 'bot');

  assert.equal(comments.getSize(), 14);
  comments.adjust(1);
  assert.equal(getPopupFontSizePreference(book, 'comments').getSize(), 15);
  assert.deepEqual([...storage.values()], ['15']);
  assert.equal(getPopupFontSizePreference(otherBook, 'comments').getSize(), 14);
  assert.deepEqual([clipMemo, translation, ocr, bot].map((popup) => popup.getSize()), [14, 14, 14, 14]);
  comments.adjust(-1);
  assert.equal(comments.getSize(), 14);
  assert.equal(storage.size, 0);
});

test('invalid stored values use the default and adjustments stop at the limits', () => {
  const preference = getPopupFontSizePreference('limits', 'translation');
  preference.adjust(1);
  const [key] = storage.keys();
  storage.set(key, '15.5');
  assert.equal(preference.getSize(), 14);
  for (let step = 0; step < 30; step++) preference.adjust(1);
  assert.equal(preference.getSize(), 32);
  for (let step = 0; step < 30; step++) preference.adjust(-1);
  assert.equal(preference.getSize(), 10);
});

test('only matching storage events notify a subscriber and writes work when storage is blocked', () => {
  const preference = getPopupFontSizePreference('separate tabs', 'ocr');
  const seen = [];
  const unsubscribe = preference.subscribe(() => seen.push(preference.getSize()));
  preference.adjust(1);
  const [key] = storage.keys();
  storage.set(key, '19');
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'unrelated' }));
  window.dispatchEvent(Object.assign(new Event('storage'), { key }));
  window.localStorage.setItem = () => { throw new Error('quota exceeded'); };
  preference.adjust(1);
  unsubscribe();
  preference.adjust(1);
  assert.deepEqual(seen, [15, 19, 20]);
  assert.equal(preference.getSize(), 21);
});
