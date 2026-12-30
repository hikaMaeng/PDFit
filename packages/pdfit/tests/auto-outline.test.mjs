import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readPdfOutline } from '../dist/common/outlines/pdfOutline.js';
import { OutlineModel } from '../dist/front/viewer/outlineModel.js';

const contents = '차 례\n제1장 첫 걸음 …… 1\n1.1 설치 방법 ··· 2\n1.2 파일 열기 | 5';
const book = { 2: contents, 3: '제2장 작업 자동화 10\n2.1 예제 실행 11\n2.2 확인 불가 15',
  4: '제1장 첫 걸음', 5: '1.1 설치 방법', 7: '1.2 파일\n열기', 8: '제2장\n작업 자동화', 10: '2.1 예제 실행' };

function reader(pages, count = 11) {
  const source = {
    numPages: count, getPageLabels: async () => null,
    getPage: async page => ({
      getViewport: () => ({ width: 100, height: 100, convertToViewportPoint: (x, y) => [x, y] }),
      getTextContent: async () => ({ items: (pages[page] ?? '').split('\n')
        .map((str, i) => ({ str, transform: [1, 0, 0, 1, 0, 5 * i] })) }),
    }),
  };
  return (signal, observer, options) => readPdfOutline(source, undefined, signal, observer, options);
}

test('detects consecutive contents sheets and searches headings, not printed page labels', async () => {
  let range;
  const result = await reader(book)(undefined, undefined, { extracted: found => { range = found; } });
  assert.deepEqual(range, { start: 2, end: 3 });
  assert.deepEqual(result.entries.map(e => e.page), [4, 5, 7, 8, 10, null]);
  assert.deepEqual(result.entries.map(e => e.depth), [0, 1, 1, 0, 1, 1]);
  assert.equal(result.entries[2].title, '1.2 파일 열기');
});

test('explicit range and saved OCR work beyond the automatic search window and 600 pages', async () => {
  const source = { 38: 'Contents\nChapter 1 Getting started ... 1\n1.1 Install tools ... 3', 601: '1.1 Install tools' };
  const result = await reader({ 50: 'Chapter 1 Getting started' }, 601)(undefined, undefined, {
    range: { start: 38, end: 38 }, cached: async () => async page => source[page], extracted() {},
  });
  assert.deepEqual(result.entries.map(e => e.page), [50, 601]);
});

test('does not link to a list, a repeated title, or the table itself', async () => {
  const pages = { 1: '목차\n1.1 새 문서 1\n1.2 편집 도구 2\n1.3 저장하기 3',
    2: '1.1 새 문서\n1.2 편집 도구\n1.3 저장하기', 3: '1.1 새 문서', 4: '1.1 새 문서', 6: '1.3 저장하기' };
  const result = await reader(pages)(undefined, undefined, { extracted() {} });
  assert.deepEqual(result.entries.map(e => e.page), [null, null, 6]);
});

test('joins wrapped titles, removes running folios and locates each summary in its own chapter', async () => {
  const pages = {
    1: '차 례\nCHAPTER 1 모형 1\nCOLUMN 긴 제목의\n나머지 2\n요약 3\n차 례 ⅵ',
    2: 'CHAPTER 2 실험 6\n새로운 플로 기반 모형의 장점 7\n요약 9\nvii 차례',
    3: 'CHAPTER 1 모형', 4: 'COLUMN 긴 제목의 나머지', 5: '요약',
    8: 'CHAPTER 2 실험', 9: '새로운 플로우 기반 모형의 장점', 11: '요약',
  };
  const result = await reader(pages)(undefined, undefined, { extracted() {} });
  assert.deepEqual(result.entries.map(e => e.page), [3, 4, 5, 8, 9, 11]);
  assert.deepEqual(result.entries.map(e => e.depth), [0, 1, 1, 0, 1, 1]);
});

test('preview stays private until save, checks the original and refuses concurrent replacement', async () => {
  const original = [{ key: '0', title: '이전 목차', depth: 0, page: 1 }];
  const writes = [];
  const model = new OutlineModel(reader(book), {
    load: async () => original,
    savePreview: async (entries, expected) => { writes.push({ entries, expected }); return 'exists'; },
  });
  await model.load();
  await model.buildFromPages(11);
  assert.equal(model.mode, 'review');
  assert.equal(model.visibleOutline.entries.length, 6);
  model.cancel();
  assert.deepEqual(model.visibleOutline.entries, original);
  await model.buildFromPages(11, 2, 2);
  await model.buildFromPages(11, 3, 2);
  assert.equal(model.autoError, 'range');
  assert.equal(model.visibleOutline.entries.length, 3);
  assert.equal(writes.length, 0);
  model.edit();
  const form = new FormData();
  for (const { id, entry } of model.draft) {
    form.set('title-' + id, entry.title);
    form.set('page-' + id, entry.page ?? '');
  }
  await model.save(form, 11);
  assert.deepEqual(writes[0].expected, original);
  assert.deepEqual(writes[0].entries.map(e => e.page), [4, 5, 7]);
  assert.equal(model.error, 'conflict');
  assert.equal(model.result.entries, original);
});

test('a nearby verified page resolves a short OCR omission but printed numbers alone never link', async () => {
  const pages = {
    1: '목차\nChapter 3 변환 이론 21\n기본 모형 21\n표현 변환의 학습 22\n추가 개념 23\n훈련 결과의 해석 24',
    4: 'CHAPTER\n3\n변환 이론\n기본 모형', 5: '표현 변환 학습', 6: '다른 내용', 9: '훈련 결과 해석',
  };
  const result = await reader(pages)(undefined, undefined, { extracted() {} });
  assert.deepEqual(result.entries.map(e => e.page), [4, 4, 5, null, null]);
});

test('missing text, read failure and cancellation leave a deleted outline intact', async () => {
  const model = new OutlineModel(reader({}), { load: async () => [] });
  await model.load();
  await model.buildFromPages(11);
  assert.equal(model.autoError, 'missing');
  const task = model.buildFromPages(11);
  model.cancel();
  await task;
  assert.equal(model.mode, 'view');
  assert.equal(model.result.status, 'deleted');
  const broken = new OutlineModel(reader(book), { load: async () => [], cached: async () => { throw Error(); } });
  await broken.load();
  await broken.buildFromPages(11);
  assert.equal(broken.autoError, 'read');
  assert.equal(broken.result.status, 'deleted');
});

test('matches a four-line chapter title and repeated spelling differences near a verified heading', async () => {
  const pages = {
    1: '목차\nChapter 5 새로운 기술의 미래와 전망 21\n간단한 예시 21\n플로우 모형과 플로우 표현을 연결하는 새로운 플로우 23',
    4: 'CHAPTER\n5\n새로운 기술의\n미래와 전망\n간단한 예시',
    6: '플로 모형과 플로 표현을 연결하는 새로운 플로',
  };
  const result = await reader(pages)(undefined, undefined, { extracted() {} });
  assert.deepEqual(result.entries.map(e => e.page), [4, 4, 6]);
});

test('reviewed pages save once against a missing outline and reload in the same order', async () => {
  let stored = null, writes = 0;
  const model = new OutlineModel(reader(book), {
    load: async () => stored,
    savePreview: async (entries, expected) => {
      assert.equal(expected, null);
      stored = entries;
      writes++;
      return 'saved';
    },
  });
  await model.load();
  await model.buildFromPages(11);
  model.edit();
  const form = new FormData();
  for (const { id, entry } of model.draft) {
    form.set('title-' + id, entry.title);
    form.set('page-' + id, entry.page ?? '');
  }
  await Promise.all([model.save(form, 11), model.save(form, 11)]);
  assert.equal(writes, 1);
  assert.equal(model.mode, 'view');
  await model.load();
  assert.deepEqual(model.result.entries.map(e => e.page), [4, 5, 7, 8, 10, null]);
});

test('a row inserted below uses the live depth, keeps adjacent fields and saves in display order', async () => {
  const original = [
    { key: 'a', title: 'First', page: 1, depth: 0 },
    { key: 'b', title: 'Next', page: null, depth: 1 },
  ];
  let saved;
  const model = new OutlineModel(reader(book), {
    load: async () => original,
    save: async entries => { saved = entries; return true; },
  });
  await model.load();
  model.edit();
  const [first, next] = model.draft;
  const form = new FormData();
  form.set('title-' + first.id, 'Revised');
  form.set('page-' + first.id, '2');
  form.set('title-' + next.id, 'Next');
  model.shiftDepth(0, 1);
  model.insertBelow(0);
  const added = model.draft[1];
  assert.equal(added.depth, 1);
  assert.equal(added.entry, undefined);
  assert.equal(model.draft[2], next);
  assert.equal(new Set(model.draft.map(row => row.id)).size, 3);
  model.shiftDepth(0, -1);
  form.set('title-' + added.id, 'Inserted');
  form.set('page-' + added.id, '3');
  await model.save(form, 11);
  assert.deepEqual(saved, [
    { key: '0', title: 'Revised', page: 2, depth: 0 },
    { key: '1', title: 'Inserted', page: 3, depth: 1 },
    { key: '2', title: 'Next', page: null, depth: 1 },
  ]);
});

test('indentation stays in bounds and cancelled edits leave the source intact', async () => {
  const original = [{ key: '1', title: 'Start', depth: 0, page: 1 }];
  const model = new OutlineModel(reader(book), { load: async () => original });
  await model.load();
  model.edit();
  model.shiftDepth(0, -1);
  assert.equal(model.draft[0].depth, 0);
  for (let i = 0; i < 33; i++) model.shiftDepth(0, 1);
  model.insertBelow(0);
  assert.deepEqual(model.draft.map(row => row.depth), [31, 31]);
  model.removeRow(0);
  model.removeRow(0);
  assert.equal(model.draft.length, 1);
  assert.equal(model.draft[0].entry, undefined);
  assert.equal(model.draft[0].depth, 0);
  model.cancel();
  assert.equal(model.visibleOutline.entries.length, 1);
  assert.equal(model.visibleOutline.entries[0].depth, 0);
  assert.equal(model.visibleOutline.entries[0].title, 'Start');
});

test('the entry limit applies to insertion and a deleted row frees one slot', async () => {
  const entries = Array.from({ length: 5000 }, (_, i) => ({ key: String(i), title: 'Item', depth: 1, page: 2 }));
  const model = new OutlineModel(reader(book), { load: async () => entries });
  await model.load();
  model.edit();
  model.insertBelow(0);
  assert.equal(model.draft.length, 5000);
  assert.equal(model.draft[1].entry, entries[1]);
  model.removeRow(1);
  model.insertBelow(0);
  assert.equal(model.draft.length, 5000);
  assert.equal(model.draft[1].entry, undefined);
  assert.equal(model.draft[1].depth, 1);
});
