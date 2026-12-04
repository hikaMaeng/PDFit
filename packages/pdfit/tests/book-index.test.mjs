import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBookIndexWriteRequest } from '../dist/common/protocol/book-index/index.js';
import { parseIndexPages, parseOcrIndex } from '../dist/front/model/book-index/parseOcrIndex.js';
import { createBookBotEdits } from '../dist/server/book-bot/edits.js';
import { createBookBotLibraryTools } from '../dist/server/book-bot/libraryTools.js';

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

test('the index reset tool clears terms and all page mapping for the current book and can be retried', async () => {
  const book = { folder: 'Fixture', filename: 'Index.pdf' };
  const initial = { index: { firstPdfPage: 8, entries: [{ term: 'Fixture', pages: [1] }], pageMap: [[1, 7], [3, null]] }, revision: 'r1' };
  let stored = initial;
  let writes = 0;
  const bookIndex = {
    read: async (target) => { assert.deepEqual(target, book); return stored; },
    write: async (target, { index, expectedRevision }) => {
      assert.deepEqual(target, book);
      assert.equal(expectedRevision, stored.revision);
      writes += 1;
      return stored = { index, revision: 'r3' };
    },
  };
  const edits = createBookBotEdits({ bookIndex });
  const services = { index: bookIndex, edits };
  const store = { markEditApplied() {} };
  const tools = createBookBotLibraryTools(services, store, book, 'Fixture', '찾아보기를 초기화해 줘', null, 'pdf1');
  assert.ok(tools.tools.find(({ function: fn }) => fn.name === 'book_index').function.parameters.properties.action.enum.includes('reset'));
  assert.equal((await tools.invoke('book_index', { action: 'reset', term: 'Fixture' })).error, 'invalid_arguments');
  assert.equal((await tools.invoke('book_index', { action: 'reset' })).status, 'queued_for_save');
  assert.deepEqual(tools.preparedEdit.change, { kind: 'index-reset' });
  assert.equal(writes, 0);

  stored = { index: { ...initial.index, entries: [{ term: 'Newer edit', pages: [2] }] }, revision: 'r2' };
  assert.equal(await edits.apply(book, 'turn1', tools.preparedEdit), false);
  assert.equal(writes, 0);
  tools.discardEdit();
  assert.equal((await tools.invoke('book_index', { action: 'reset' })).status, 'queued_for_save');
  assert.equal(await edits.apply(book, 'turn2', tools.preparedEdit), true);
  assert.deepEqual(stored.index, { firstPdfPage: 1, entries: [] });
  assert.equal(await edits.apply(book, 'turn2', tools.preparedEdit), true);
  assert.equal(writes, 1);
});
