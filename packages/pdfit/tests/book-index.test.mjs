import assert from 'node:assert/strict';
import test from 'node:test';
import { BookIndexModel } from '../dist/front/model/book-index/model.js';
import { randomUUID } from 'node:crypto';
import { parseBookIndexWriteRequest } from '../dist/common/protocol/book-index/index.js';
import { parseIndexPages, parseOcrIndex } from '../dist/front/model/book-index/parseOcrIndex.js';

test('an overlapping index load shares the read and a later read checks the revision', async t => {
  const model = new BookIndexModel({ folder: 'test', filename: 'book.pdf' });
  let stored = { index: { firstPdfPage: 1, entries: [{ term: 'alpha', pages: [1] }] }, revision: randomUUID() };
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ stored }));
  await Promise.all([model.load(), model.load()]);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(model.error, null);
  const first = model.savedIndex;
  await model.load();
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(model.savedIndex, first);
  stored = { ...stored, revision: randomUUID() };
  await model.load();
  assert.notEqual(model.savedIndex, first);
  stored = null;
  await model.load();
  assert.equal(model.hasSnapshot, false);
});

test('OCR normalization preserves terms with digits and merges repeated print references', () => {
  const index = parseOcrIndex([
    'ㅍ',
    '편향　４５、１６３   필터  221',
    '편향 ........ 45, 168–170',
    'ISO 9001 표준  34',
    '3D 합성곱 21',
    '표준편차',
    '650',
    '672 \\ 찾아보기',
    '페이지 판독 불가',
  ].join('\n'));
  assert.deepEqual(index, {
    entries: [
      { term: '편향', pages: [45, 163, 168, 169, 170] },
      { term: '필터', pages: [221] },
      { term: 'ISO 9001 표준', pages: [34] },
      { term: '3D 합성곱', pages: [21] },
      { term: '표준편차', pages: [650] },
    ],
    review: ['페이지 판독 불가'],
  });
});

test('page parsing bounds range expansion and rejects incomplete or inverted lists', () => {
  assert.deepEqual(parseIndexPages('90–92, 91; 4'), [4, 90, 91, 92]);
  for (const input of ['0', '2-', '8–2', '4–999999', '17, XX']) assert.equal(parseIndexPages(input), null);
});

test('wire validation rejects duplicate normalized terms and keeps original page numbers', () => {
  const index = { firstPdfPage: 7, entries: [{ term: '편향', pages: [163, 45, 45] }] };
  assert.deepEqual(parseBookIndexWriteRequest({ index, expectedRevision: null }), {
    index: { firstPdfPage: 7, entries: [{ term: '편향', pages: [45, 163] }] },
    expectedRevision: null,
  });
  assert.equal(parseBookIndexWriteRequest({
    index: { ...index, entries: [{ term: 'AI', pages: [1] }, { term: 'ａｉ', pages: [2] }] },
    expectedRevision: null,
  }), null);
});
