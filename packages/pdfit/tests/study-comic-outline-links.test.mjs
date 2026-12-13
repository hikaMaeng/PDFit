import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBatchPrepare } from '../dist/server/study-comic/batchPrepare.js';
import { rebuildBatchOutline } from '../dist/server/study-comic/batchOutline.js';
import { linkBatchOutline } from '../dist/server/study-comic/outlineLinks.js';

const book = { folder: 'Library', filename: 'Synthetic.pdf' };
const total = 24;
const outline = [
  { key: '0', title: 'Chapter 1 규칙', depth: 0, page: null },
  { key: '0.0', title: '01-1 _ 알파 함수', depth: 1, page: 2 },
  { key: '0.1', title: '01-2 _ 베타 처리', depth: 1, page: null },
  { key: '0.2', title: '01-3 _ 감마 반환', depth: 1, page: null },
  { key: '0.3', title: '실습 02 결과 비교 모두 검증하기', depth: 1, page: null },
];
const fragments = new Map([
  [2, '목차\n01.1 알파 함수 5\n01.2 베타 처리 8\n01.3 감마 반환 11\n실습 02 결과 비교\n모두 검증하기 12'],
  [4, '01-1 알파 함수\n01-2 베타 처리\n01-3 감마 반환'],
  [7, '01-1 알파 함수'], [10, '01-2 베타 처리'], [13, '01-3 감마 반환'], [14, '검증 결과 설명'],
]);
const pages = Array.from({ length: total }, (_, index) => ({ page: index + 1, text: fragments.get(index + 1) ?? '' }));
const expected = [4, 7, 10, 13, 14];
const metadataOnly = entries => entries.map(({ page, ...entry }) => entry);

test('links a chapter overview and corroborated printed pages without adopting the printed contents or chapter summaries as section starts', () => {
  const result = linkBatchOutline(outline, pages, total);
  assert.deepEqual(result.map(entry => entry.page), expected);
  assert.deepEqual(metadataOnly(result), metadataOnly(outline));
  assert.deepEqual(outline.map(entry => entry.page), [null, 2, null, null, null]);
});

test('retains uncorroborated page links and rejects printed pages without three independent body anchors', () => {
  const reduced = pages.filter(({ page }) => page !== 13);
  const result = linkBatchOutline(outline, reduced, total);
  assert.deepEqual(result.map(entry => entry.page), [4, 7, 10, null, null]);
  assert.equal(linkBatchOutline(outline, pages.filter(({ page }) => page !== 14), total)[4].page, null);
  const competing = pages.map(row => row.page === 14 ? { ...row, text: '01-3 감마 반환' } : row);
  assert.equal(linkBatchOutline(outline, competing, total)[3].page, null);
});

test('keeps nested numbers distinct and declines exercises with an ambiguous reused number and title', () => {
  const entries = [
    { key: '0', title: '1.1 합성 입력', depth: 0, page: null },
    { key: '0.0', title: '1.1.1 하위 입력 첫째', depth: 1, page: null },
    { key: '0.1', title: '1.1.2 하위 입력 둘째', depth: 1, page: null },
    { key: '1', title: '실습 01 공통 제목', depth: 0, page: null },
    { key: '2', title: '실습 01 공통 제목', depth: 0, page: null },
    { key: '3', title: '실습 01 고유 이름', depth: 0, page: null },
  ];
  const source = ['1.1.1 하위 입력 첫째', '1.1.2 하위 입력 둘째', '실습 01 공통 제목', '실습 01 고유 이름']
    .map((text, index) => ({ page: index + 5, text }));
  const result = linkBatchOutline(entries, source, total);
  assert.deepEqual(result.map(entry => entry.page), [null, 5, 6, null, null, 8]);
  assert.deepEqual(metadataOnly(result), metadataOnly(entries));
});

test('repairs a newly imported outline with saved OCR before initialization and keeps a saved user outline', async () => {
  let saved = null;
  let reads = 0;
  const prepare = createBatchPrepare({
    pdfPageCount: async () => total,
    readPdfOutline: async () => ({ status: 'ok', entries: outline }),
    listScanPages: async () => ({ pages: [...fragments.keys()].map(page => page - 1), blankPages: [] }),
    getCachedPages: async (_folder, _filename, indices, revision) => {
      assert.ok(!indices.length || revision === 'same-source');
      reads++;
      return { sourceRevision: 'same-source', pages: indices.map(index => ({ text: pages[index].text })) };
    },
  }, {
    getBookOutline: async () => saved,
    initializeBookOutline: async (_folder, _filename, result) => { saved = result; return true; },
  });
  assert.deepEqual(await prepare(book, 'outline'), { state: 'done', done: 5, total: 5 });
  assert.deepEqual(saved.map(entry => entry.page), expected);
  assert.equal(reads, 3);
  saved = [{ ...saved[0], title: '사용자가 작성한 목차' }];
  assert.deepEqual(await prepare(book, 'outline'), { state: 'done', done: 1, total: 1 });
  assert.equal(reads, 3);
});

test('repairs a partial outline inferred from OCR using the same cached pages', async () => {
  const source = new Map([
    [2, '목차\n1.1 알파 함수 ... 5\n1.2 베타 처리 ... 8\n1.3 감마 반환 ... 11\n실습 02 결과 비교하기 ... 12'],
    [7, '1.1 알파 함수'], [10, '1.2 베타 처리'], [13, '1.3 감마 반환'], [14, '실습 결과 분석'],
  ]);
  const reads = new Set();
  let saved = null;
  const prepare = createBatchPrepare({
    pdfPageCount: async () => total,
    readPdfOutline: async () => ({ status: 'failed', reason: 'empty' }),
    listScanPages: async () => ({ pages: [...source.keys()].map(page => page - 1), blankPages: [] }),
    getCachedPages: async (_folder, _filename, indices) => ({ sourceRevision: 'same-source', pages: indices.map(index => {
      assert.ok(!reads.has(index));
      reads.add(index);
      return { text: source.get(index + 1) };
    }) }),
  }, {
    getBookOutline: async () => saved,
    initializeBookOutline: async (_folder, _filename, result) => { saved = result; return true; },
  });
  assert.deepEqual(await prepare(book, 'outline'), { state: 'done', done: 4, total: 4 });
  assert.deepEqual(saved.map(entry => entry.page), [7, 10, 13, 14]);
  assert.equal(reads.size, source.size);
});

test('rebuild preview and hash apply preserve titles and refuse a book after comic production starts', async () => {
  const state = { id: 'batch', status: 'paused', books: [{ ...book, stage: 'comic', done: total, total, startedAt: 100,
    sections: outline.map(({ key }) => ({ key, state: 'pending' })) }] };
  const writes = [];
  const client = {
    release() {},
    async query(sql, params) {
      if (sql.includes('FROM study_comic_batch')) return { rows: [{ body: structuredClone(state) }] };
      if (sql.includes('FROM book_outlines')) return { rows: [{ entries: outline, source_size: 100, source_modified_at: 'fixture' }] };
      if (sql.includes('FROM book_page_ocr_search')) return { rows: pages };
      if (sql.startsWith('UPDATE')) writes.push({ sql, params });
      return { rows: [] };
    },
  };
  const pool = { connect: async () => client };
  const preview = await rebuildBatchOutline(pool, state.id, 1);
  assert.deepEqual(preview.entries.map(entry => entry.page), expected);
  assert.deepEqual(metadataOnly(preview.entries), metadataOnly(outline));
  assert.equal(writes.length, 0);
  await assert.rejects(rebuildBatchOutline(pool, state.id, 1, 'stale'), /Preview changed/);
  assert.equal(writes.length, 0);
  assert.equal((await rebuildBatchOutline(pool, state.id, 1, preview.hash)).applied, true);
  assert.deepEqual(JSON.parse(writes[0].params[2]), preview.entries);
  const updated = JSON.parse(writes[1].params[0]);
  assert.equal(updated.books[0].stage, 'outline');
  assert.equal(updated.books[0].sections, undefined);
  state.books[0].sections[0].jobId = 'already-started';
  await assert.rejects(rebuildBatchOutline(pool, state.id, 1), /untouched book/);
  assert.equal(writes.length, 2);
});

test('rebuild retains the existing replacement path for an already linked outline', async () => {
  const old = [{ key: '0', title: '이전 제목', depth: 0, page: 1 }];
  const state = { id: 'batch', status: 'paused', books: [{ ...book, stage: 'comic', done: 2, total: 2, startedAt: 100,
    sections: [{ key: '0', state: 'pending' }] }] };
  const pool = { connect: async () => ({ release() {}, async query(sql) {
    if (sql.includes('FROM study_comic_batch')) return { rows: [{ body: state }] };
    if (sql.includes('FROM book_outlines')) return { rows: [{ entries: old }] };
    if (sql.includes('FROM book_page_ocr_search')) return { rows: [{ page: 1, text: '1.1 새 제목' }, { page: 2, text: '1.2 후속 제목' }] };
    return { rows: [] };
  } }) };
  const result = await rebuildBatchOutline(pool, state.id, 1);
  assert.equal(result.source, 'body_headings');
  assert.deepEqual(result.entries.map(entry => entry.page), [1, 2]);
});
