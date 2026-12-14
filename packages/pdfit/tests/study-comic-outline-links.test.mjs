import assert from 'node:assert/strict';
import { test } from 'node:test';
import { comicSection } from '../dist/common/protocol/study-comic/index.js';
import { createBatchComics } from '../dist/server/study-comic/batchComics.js';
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

const unitTitles = [
  '첫째 마당 인공지능 개념 이해', 'UNIT 01 인공지능 개념 이해하기', '1 인공지능이란', '2 머신러닝이란',
  '3 코랩 환경 설정하기', '4 생성형 인공지능', 'UNIT 02 머신러닝 학습 방법 살펴보기', '1 지도 학습',
  'UNIT 03 배열 다루기', '1 배열 초기화', '2 배열의 차원', '3 코랩 환경 설정하기',
  '4 배열의 모양', '5 데이터 정규화', '6 학습 결과 확인',
];
const unitEntries = unitTitles.map((title, i) => ({ key:String(i), title, page:i === 6 ? 22 : null, depth:0 }));
const unitContents = [
  { page:10, text:['첫째', '마당 인공지능 개념 이해', 'UNIT01 인공지능 개념 이해하기 016', '인공지능이란 016',
    '② 머신러닝이란 017', '3 코랩 환경 설정하기 019', '4 생성형 인공지능 019',
    'QUNT02 머신러닝 학습 방법 실퍼보기 022', '1 지도 학습 023'].join('\n') },
  { page:11, text:['UNT03 배열 다루기 050', '1 배열 초기화 050', '2 배열의 차원 051',
    '3 코랩 환경 설정하기 053', '4 배열의 모양 057', '5 데이터 정규화 060', '6 학습 결과 확인 061'].join('\n') },
];
const unitBody = [
  { page:16, text:'UNIT 01 인공지능 개념 이해하기\n인공지능이란' },
  { page:17, text:'② 머신러닝이란' }, { page:19, text:'3 코랩 환경 설정하기' },
  { page:23, text:'1 지도 학습' }, { page:50, text:'UNIT03 배열 다루기' },
  { page:51, text:'설명만 남은 본문' }, { page:53, text:'3 코랩 환경 설정하기' },
  { page:57, text:'설명만 남은 본문' }, { page:61, text:'설명만 남은 본문' },
];

test('two ordered, dense unlabelled lists are excluded as destinations and use only confirmed body offsets', () => {
  const before = structuredClone(unitEntries);
  const linked = linkBatchOutline(unitEntries, [...unitContents, ...unitBody], 400);
  assert.deepEqual(linked.map(row => row.page), [null,16,16,17,19,19,22,23,50,50,51,53,57,null,61]);
  assert.deepEqual(metadataOnly(linked), metadataOnly(before));
  assert.deepEqual(unitEntries, before);
  const insufficient = linkBatchOutline(unitEntries, [...unitContents, ...unitBody.filter(row => row.page !== 23 && row.page !== 50)], 400);
  assert.equal(insufficient[4].page, null);
  assert.equal(insufficient[12].page, null);
});

test('single body sheets, numerical tables, reversed rows and UNIT versions cannot establish contents evidence', () => {
  const table = Array.from({length:12}, (_, n) => '데이터 값 ' + n + ' ' + (50+n)).join('\n');
  const versions = unitContents[1].text.split('\n').map((line, i) => 'UNIT ' + (i+1) + '.1 ' + line).join('\n');
  for (const sample of [[], [unitContents[0]], [unitContents[0], {page:11, text:table}],
    [unitContents[0], {page:11, text:versions}], [unitContents[0], {...unitContents[1], page:12}],
    [unitContents[0], {page:11, text:unitContents[1].text.split('\n').reverse().join('\n')}]]) {
    assert.deepEqual(linkBatchOutline(unitEntries, [...sample, ...unitBody], 400), unitEntries);
  }
});

test('seven unlabelled contents sheets match dotted sections and appendix paths, never their own page numbers', () => {
  const headings = ['LLM이란 무엇인가요?', 'LLM 애플리케이션', 'LLM의 구축 단계', '학습 자료 준비', '토큰 나누기', '기본 모형 평가'];
  const titles = ['대규모 언어 모델 이해하기'];
  const pages = [{ page:21, text:titles[0] }];
  const expected = [21];
  for (const [sheet, root] of ['1','2','3','4','5','6','A'].entries()) {
    const lines = sheet ? [] : ['- 대규모 언어 모델 이해하기 023'];
    for (const [i, heading] of headings.entries()) {
      const path = root === 'A' && i === 1 ? 'A.1.2' : root + '.' + (i+1);
      const title = path + ' ' + heading;
      const printed = 25 + sheet * 50 + [0,2,3,6,8,11][i];
      titles.push(title);
      lines.push(title + ' ' + String(printed).padStart(3, '0'));
      expected.push(printed - 2);
      pages.push({ page:printed - 2, text:sheet === 0 && i < 2 ? title : '본문 설명' });
    }
    pages.push({ page:14 + sheet, text:lines.join('\n') });
  }
  pages.sort((a,b) => a.page - b.page);
  const entries = titles.map((title, index) => ({ key:String(index), title, page:index === 1 || index === 3 ? 14 : null, depth:0 }));
  const linked = linkBatchOutline(entries, pages, 420);
  assert.deepEqual(linked.map(row => row.page), expected);
  assert.deepEqual(metadataOnly(linked), metadataOnly(entries));
  assert.equal(entries[1].page, 14);
  const sparse = linkBatchOutline(entries, pages.filter(row => row.page !== 25), 420);
  assert.equal(sparse[1].page, 23);
  assert.equal(sparse[3].page, null);
  assert.equal(sparse.at(-1).page, null);
});

test('consecutive version lists and repeated numerical table labels are not unlabelled contents', () => {
  for (const label of [
    i => '1.2.' + (i+1) + ' ' + ['stable','release','beta'][i%3],
    i => '2.' + (i+1) + ' 모델 평가지표',
  ]) {
    const entries = Array.from({length:12}, (_, i) => ({key:String(i), title:label(i), depth:0, page:null}));
    const lists = [0,6].map((start, sheet) => ({page:14 + sheet, text:entries.slice(start, start+6)
      .map((row, i) => row.title + ' ' + (40 + start + i)).join('\n')}));
    const body = entries.map((row,i) => ({page:38+i, text:i < 3 ? row.title : '본문 설명'}));
    const linked = linkBatchOutline(entries, [...lists,...body], 420);
    assert.ok(linked.slice(3).every(row => row.page === null));
  }
});

const nestedTitles = [
  '1부 모형 설계와 평가', '1장 입력 준비', '1.1 데이터 모으기', '1.2 원본 확인', '1.3 내용 정리',
  '2장 모형 설계', '2.1 모형 고르기', '2.2 비용 비교', '2.3 정확도 확인', '3장 모형 배포',
];
const nestedOutline = nestedTitles.map((title, i) => ({ key:String(i), title,
  depth:title.includes('부 ') ? 0 : title.includes('장 ') ? 1 : 2, page:i === 1 ? 13 : null }));
const paragraph = '본문 설명\n'.repeat(7);
const nestedPages = [
  { page:10, text:['1장 입력 준비', '1.1 데이터 모으기 14', '1.1.1 기본 형식 14', '1.1.2 변환 15',
    '1.2 원본 확인 16', '1.2.1 누락 16', '1.2.2 중복 17', '1.3 내용 정리 18'].join('\n') },
  { page:11, text:['2장 모형 설계', '2.1 모형 고르기 22', '2.1.1 목표 22', '2.1.2 결과 23',
    '2.2 비용 비교 24', '2.2.1 시간 24', '2.2.2 인력 25', '2.3 정확도 확인 26'].join('\n') },
  { page:12, text:'모형 설계와\n평가' }, { page:13, text:'1장 입력 준비\n2장 모형 설계\n3장 모형 배포' },
  { page:14, text:'인력 준버\n' + paragraph + '1장 입력 준비 13' },
  { page:15, text:paragraph + '1.1 데이터 모으기\n설명' },
  { page:17, text:paragraph + '1.2 원본 확인\n1장 입력 준비 16' },
  { page:19, text:paragraph + '1.3 내용 정리\n1장 입력 준비 18' },
  { page:22, text:'모형설계\n' + paragraph + '2장 모형 설계 21' },
  { page:23, text:paragraph + '2.1 모형 고르기' },
  { page:25, text:paragraph + '2.2.1 시간\n2장 모형 설계 24' },
  { page:27, text:paragraph + '2.3 정확도 확인\n2장 모형 설계 26' },
  { page:30, text:paragraph + '3장 모형 배포 29' },
];

test('dense unlabelled subheadings distinguish volume lists, chapter starts and mid-page sections from running footers', () => {
  const intro = { page:8, text:'책의 구성\n1부 모형 설계와 평가\n이 부에서는 입력을 준비합니다.' };
  const linked = linkBatchOutline(nestedOutline, [intro, ...nestedPages], 200);
  assert.deepEqual(linked.map(row => row.page), [12,14,15,17,19,22,23,25,27,null]);
  assert.deepEqual(metadataOnly(linked), metadataOnly(nestedOutline));
  assert.equal(nestedOutline[1].page, 13);
  assert.deepEqual(linkBatchOutline(linked, nestedPages, 200), linked);
});

test('running footers cannot replace a missing chapter opener without the first section and matching folio', () => {
  const noFirst = nestedPages.filter(row => row.page !== 15);
  const wrongFolio = nestedPages.map(row => row.page === 14 ? { ...row, text:row.text.replace('준비 13', '준비 14') } : row);
  for (const sample of [noFirst, wrongFolio]) {
    const linked = linkBatchOutline(nestedOutline, sample, 200);
    assert.equal(linked[1].page, null);
    assert.equal(linked.at(-1).page, null);
  }
  const oneSheet = nestedPages.filter(row => row.page !== 11);
  assert.equal(linkBatchOutline(nestedOutline, oneSheet, 200)[7].page, null);
});

const chapterTitles = [
  'CHAPTER 0 모델이 만들어지기까지', '0.1 구성 요소', '0.2 LLM의 사전 학습', '0.3 LLM의 사후 학습',
  'CHAPTER 1 토크나이저 (기본편)', '1.1 문자 토큰화', '1.2 바이트 토큰화',
  '1.3 BPE 학습 알고리즘', '1.4 인코딩과 디코딩',
];
const chapters = chapterTitles.map((title, index) => ({ key:String(index), title,
  depth:title.startsWith('CHAPTER') ? 0 : 1, page:index === 0 ? 389 : null }));
const chapterPages = [
  { page:15, text:['CONTENTS', 'CHAPTER O모델이 만들어지기까지', '0.1 구성요소… 27',
    '0.2 LLM의사전학습 32', '0.3 LLM의 사후 학습 36', 'CHAPTER1 토크나이저(기본편)',
    '1.1 문자 토큰화 49', '1.1.1 문자 처리 50', '1.2 바이트 토큰화 52'].join('\n') },
  { page:16, text:['1.3 BPE 학습 알고리즘 55', '1.3.1 동작 메커니즘 55', '1.3.2 BPE 58',
    '1.3.3 동작 확인 62', '1.4 인코딩과 디코딩 63'].join('\n') },
  { page:28, text:'CHAPTER (U\n모델이만들어지기까지' },
  { page:33, text:'0.2LLM의 사전 학습' }, { page:37, text:'0.3 LLM의 사후 학습' },
  { page:38, text:'본문 설명\n0.3 LLM의 사후 학습 37' },
  { page:50, text:'CHAPTER\n토크나이저 (기본편)' }, { page:53, text:'1.2 바이트 토큰화' },
  { page:56, text:'본문 설명' }, { page:64, text:'본문 설명' },
  { page:389, text:'0장 모델이 만들어지기까지\n[Example et al., 2024]' },
];

test('detailed contents and three distinct anchors reject a late bibliography heading, including a stored link', () => {
  for (const first of [null,389]) {
    const original = chapters.map((entry, i) => i ? entry : { ...entry, page:first });
    const linked = linkBatchOutline(original, chapterPages, 402);
    assert.deepEqual(linked.map(row => row.page), [28,28,33,37,50,50,53,56,64]);
    assert.deepEqual(metadataOnly(linked), metadataOnly(original));
    assert.equal(original[0].page, first);
  }
});

test('chapter correction requires local evidence, preserves good links and never copies a child destination', () => {
  const sparse = chapterPages.filter(row => row.page !== 53);
  assert.equal(linkBatchOutline(chapters, sparse, 402)[0].page, 389);
  const unrelated = chapterPages.map(row => row.page === 33 || row.page === 37 ? { ...row, text:'본문 설명' } :
    row.page === 56 ? { ...row, text:'1.3 BPE 학습 알고리즘' } :
    row.page === 64 ? { ...row, text:'1.4 인코딩과 디코딩' } : row);
  assert.equal(linkBatchOutline(chapters, unrelated, 402)[0].page, 389);
  const conflicting = chapters.map((entry, i) => i === 3 ? { ...entry, page:391 } : entry);
  const protectedLinks = linkBatchOutline(conflicting, chapterPages, 402);
  assert.equal(protectedLinks[0].page, 389);
  assert.equal(protectedLinks[3].page, 391);
  const damaged = chapterPages.map(row => row.page === 28 ? { ...row, text:'CHAPTER (U\n다른 제목' } : row);
  const mixed = chapters.map((entry, i) => i === 4 ? { ...entry, page:49 } : entry);
  const linked = linkBatchOutline(mixed, damaged, 402);
  assert.equal(linked[0].page, null);
  assert.equal(linked[1].page, 28);
  assert.equal(linked[4].page, 49);
});

const starts = [5, 12, 21, 48, 67, 93, 124, 146, 170, 205, 223, 242, 274, 313, 349, 377, 400];
function flatParts() {
  const entries = [];
  const text = new Map();
  function add(title, page) {
    entries.push({ key: String(entries.length), title, page, depth: 0 });
  }
  for (const [i, page] of starts.entries()) {
    const part = i + 1;
    const volume = [1, 3, 6, 12].indexOf(part) + 1;
    if (volume) add(`${volume}부. AI 모형과 데이터 분석`, null);
    const title = `Part ${part}. AI 모델 학습 절차`;
    add(title, part === 3 || part === 8 ? null : page);
    text.set(page, part === 3 ? title.replace('AI', 'Al') : title);
  }
  add('이 책을 마치며', 417);
  text.set(417, '이 책을 마치며');
  text.set(4, ['Contents', ...entries.map(({ title }) => title
    .replace('부. AI', ' 부. Al').replace('Part 3.', 'P art 3.').replace('8. AI', '8. Al')), '4'].join('\n'));
  const pages = Array.from({ length: 418 }, (_, i) => ({ page: i + 1, text: text.get(i + 1) ?? '' }));
  return { entries, pages };
}

async function planned(entries, automatic) {
  const batchPool = { async query(sql, args) {
    assert.match(sql, /is_manually_edited IS FALSE/);
    assert.deepEqual(args, [book.folder, book.filename, JSON.stringify(entries)]);
    return { rowCount: automatic ? 1 : 0 };
  } };
  return createBatchComics({ store: { batchPool } }, {}, { pdfPageCount: async () => 418 },
    { getBookOutline: async () => entries }).plan(book);
}

test('a corroborated mixed contents list restores 17 distinct Part ranges and an independent closing note', async () => {
  const { entries, pages } = flatParts();
  const original = structuredClone(entries);
  assert.equal((await planned(entries, true)).length, 12);
  const linked = linkBatchOutline(entries, pages, 418);
  assert.deepEqual(entries, original);
  assert.deepEqual(linked.map(({ key, title }) => [key, title]), entries.map(({ key, title }) => [key, title]));
  assert.deepEqual(linked.filter(e => e.depth === 0).map(e => e.page), [5, 21, 93, 242, 417]);
  assert.deepEqual(linked.filter(e => e.depth === 1).map(e => e.page), starts);
  const jobs = await planned(linked, true);
  assert.deepEqual(jobs.map(job => job.key), linked.filter(e => e.depth === 1 || e.page === 417).map(e => e.key));
  const boundaries = [...starts, 417, 419];
  assert.deepEqual(jobs.map(({ key }) => {
    const { first, last } = comicSection(linked, Number(key), 418);
    return [first, last];
  }), boundaries.slice(0, -1).map((page, i) => [page, boundaries[i + 1] - 1]));
  assert.equal((await planned(linked, false)).length, 22);
});

test('does not infer group starts from broken contents order, ambiguous headings, or a separate volume page', () => {
  const { entries, pages } = flatParts();
  for (const [page, text] of [
    [4, ''], [4, pages[3].text.replace('P art 3.', 'Part 4.')],
    [4, pages[3].text.replace('3 부.', '2 부.')], [20, entries[3].title],
    [22, entries[4].title], [146, 'Part 8. 다른 주제입니다'], [93, ''],
  ]) {
    const linked = linkBatchOutline(entries, pages.map(p => p.page === page ? { page, text } : p), 418);
    assert.ok(linked.every(e => e.depth === 0));
    assert.ok(linked.filter(e => /^\d부/.test(e.title)).every(e => e.page === null));
  }
});

test('Part 1.1 is not a destination for Part 1 even with the same title', () => {
  const one = [{ key: '0', title: 'Part 1. 순차적으로 처리하는 방법', depth: 0, page: null }];
  const decimal = { page: 5, text: 'Part 1.1 순차적으로 처리하는 방법' };
  assert.deepEqual(linkBatchOutline(one, [decimal], 10), one);
  assert.equal(linkBatchOutline(one, [decimal, { page: 6, text: one[0].title }], 10)[0].page, 6);
});

test('leaves complete flat lists, existing nested paths and independent volume pages in the queue', async () => {
  const { entries, pages } = flatParts();
  const linked = linkBatchOutline(entries, pages, 418);
  const flat = linked.map(entry => ({ ...entry, depth: 0 }));
  assert.deepEqual(linkBatchOutline(flat, pages, 418), flat);
  assert.equal((await planned(flat, true)).length, 22);
  const nested = linked.map(e => e.depth === 1 ? { ...e, key: '0.' + e.key } : e);
  assert.equal((await planned(nested, true)).length, 22);
  const withIntro = linked.map((e, i) => i === 0 ? { ...e, page: 4 } : e);
  assert.equal((await planned(withIntro, true)).length, 22);
});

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
