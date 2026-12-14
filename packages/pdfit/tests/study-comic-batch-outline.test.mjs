import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOutlineFromSavedOcr } from '../dist/server/book-bot/outlineOcr.js';
import { linkBatchOutline } from '../dist/server/study-comic/outlineLinks.js';

const book = { folder: 'Fixtures', filename: '학습 안내서.pdf' };
const outline = (pages, total = 40) => buildOutlineFromSavedOcr(book, '학습 안내서', total, {
  pages: async (_book, [{ first, last }]) => pages.filter(({ page }) => page >= first && page <= last),
});

test('a repeated title cannot shift the remaining chapter to the last surviving heading', async () => {
  const toc = { page: 2, text: '목차\n1.1 첫 단계 ... 7\n요약 ... 8\n2.1 다음 단계 ... 9\n요약 ... 10' };
  const body = [
    { page: 8, text: '1.1 첫 단계\n7' }, { page: 9, text: '내용\n8' },
    { page: 10, text: '2.1 다음 단계\n9' }, { page: 11, text: '요약\n10' },
  ];
  const pages = async input => (await outline(input)).entries.map(e => e.page);
  assert.deepEqual(await pages([toc, ...body]), [8, 9, 10, 11]);
  assert.deepEqual(await pages([toc, ...body.map(p => ({ ...p, text: p.text.split('\n')[0] }))]), [8, null, 10, null]);
});

test('printed contents link to body headings and repeated footer offsets instead of a part opener', async () => {
  const result = await outline([
    { page: 3, text: '목차\n소개 ... 1\n1.1_ 기초 개념 2\n1.2_ 어떻게 학습하는가? 4' },
    { page: 4, text: '목차\n1.3_ 장치 여러 개로\n모형 만들기 | 6\n1.4_ 보존 10\n1.5_ 부록 연습 31' },
    { page: 5, text: '01\n기초\n1.1_ 기초 개념\n1.2_ 어떻게 학습하는가?\n1.3_ 장치 여러 개로 모형 만들기' },
    { page: 6, text: '1.1_ 기초 개념\n본문에는 충분한 설명이 있습니다.\n2 학습 안내서' },
    { page: 7, text: '본문 설명이 이어집니다.\nPART 01 기초 3' },
    { page: 8, text: '1.2_ 어떻게 학습하는가?\n본문이 따릅니다.\n4 | 학습 안내서' },
    { page: 10, text: '1.3_ 장치 여러 개로\n모형 만들기\n6' },
    { page: 14, text: '해당 제목은 OCR에서 손실됐습니다.' },
    { page: 28, text: '도구 버전\n0.5.4 (latest)\n여기에서 선택합니다.\n24' },
  ]);
  assert.equal(result.source, 'printed_contents');
  assert.deepEqual(result.entries.map(({ title, page }) => [title, page]), [
    ['소개', null],
    ['1.1_ 기초 개념', 6],
    ['1.2_ 어떻게 학습하는가?', 8],
    ['1.3_ 장치 여러 개로 모형 만들기', 10],
    ['1.4_ 보존', 14],
    ['1.5_ 부록 연습', null],
  ]);
});

test('body headings retain question titles while skipping version labels and numbered part previews', async () => {
  const result = await outline([
    { page: 4, text: '01\n기초\n1.1_ 기초 개념\n1.2_ 실습\n1.3_ 실험' },
    { page: 5, text: '1.1_ 기초 개념\n본문 설명입니다.' },
    { page: 8, text: '1.2 어떻게 학습하는가?\n본문 설명입니다.' },
    { page: 25, text: '도구 버전\n0.5.4 (latest)\n2.8.1 (stable)' },
  ]);
  assert.equal(result.source, 'body_headings');
  assert.deepEqual(result.entries.map(({ title, page }) => [title, page]), [
    ['1.1_ 기초 개념', 5],
    ['1.2 어떻게 학습하는가?', 8],
  ]);
});

test('the printed part hierarchy continues onto the next contents page', async () => {
  const result = await outline([
    { page: 2, text: 'Contents\nPart 1 The training process ... 1\nChapter 1 Foundations ... 1\n1.1 Preparation ... 2' },
    { page: 3, text: 'Contents\n1.2 Evaluation ... 4' },
    { page: 6, text: 'Part 1 The training process\nChapter 1 Foundations\n1' },
    { page: 7, text: '1.1 Preparation\n2' },
    { page: 9, text: '1.2 Evaluation\n4' },
  ]);
  assert.equal(result.source, 'printed_contents');
  assert.deepEqual(result.entries.map(({ page, depth }) => [page, depth]), [[6, 0], [6, 1], [7, 2], [9, 2]]);
});

test('decorated contents recover early chapters without assigning the contents sheets as destinations', async () => {
  const pages = [
    { page: 27, text: ['6》 CONTENTS', '서문', '알림', '도움말', '감사', '추천', '소개',
      'CHAPTER 1 기본 설계', '1.1 모델 개념 32', '1.2 평가 방법 업계', 'CHAPTER 2 첫 실습', '2.1 도구 설치 47'].join('\n') },
    { page: 28, text: 'CHAPTER 3 데이터 처리\n3.1 수집 67\nCHAPTER 4 정제\n4.1 변환 96\nCHAPTER 5 학습\n5.1 튜닝 120' },
    { page: 29, text: 'CONTENTS\n6.1 기록 관리 160\n6.2 실험 175' },
    { page: 30, text: '7.1 서비스 205\n7.2 운영 233' },
    { page: 31, text: '6 CONTENTS\n8.1 관측 273\n부록 A 자료 | 410' },
    { page: 32, text: 'CHAPTER 1 기본 설계\n1.1 모델 개념' },
    { page: 47, text: 'CHAPTER 2 첫 실습\n2.1 도구 설치' },
    { page: 67, text: '3.1 수집' },
    { page: 96, text: 'CHAPTER 4 정제\n4.1 변환' },
    { page: 120, text: 'CHAPTER 5 학습\n5.1 튜닝' },
    { page: 160, text: '6.1 기록 관리' }, { page: 175, text: '6.2 실험' },
    { page: 205, text: '7.1 서비스' }, { page: 233, text: '7.2 운영' },
    { page: 273, text: '8.1 관측' }, { page: 410, text: '부록 A 자료' },
  ];
  const result = await outline(pages, 510);
  assert.equal(result.source, 'printed_contents');
  const linked = linkBatchOutline(result.entries, pages, 510);
  assert.deepEqual(linked.map(row => [row.title, row.page]), [
    ['CHAPTER 1 기본 설계', 32], ['1.1 모델 개념', 32], ['1.2 평가 방법 업계', null],
    ['CHAPTER 2 첫 실습', 47], ['2.1 도구 설치', 47], ['CHAPTER 3 데이터 처리', null], ['3.1 수집', 67],
    ['CHAPTER 4 정제', 96], ['4.1 변환', 96], ['CHAPTER 5 학습', 120], ['5.1 튜닝', 120],
    ['6.1 기록 관리', 160], ['6.2 실험', 175], ['7.1 서비스', 205], ['7.2 운영', 233],
    ['8.1 관측', 273], ['부록 A 자료', 410],
  ]);
  assert.deepEqual(linked.slice(0, 5).map(row => row.depth), [0, 1, 1, 0, 1]);
});

test('a decorated word in prose, a single-chapter preview and isolated numbered examples do not seed contents', async () => {
  for (const text of [
    '이 예제의 CONTENTS\n1.1 준비 35\n2.1 평가 43',
    '6》 CONTENTS\nCHAPTER 1 개요\n1.1 준비 35\n1.2 설치 37\n1.3 연습 41',
    '6 CONTENTS\n이 문단에서 다음 표를 설명합니다.\n검색 결과는 35개입니다.',
  ]) {
    const result = await outline([{ page: 2, text }, { page: 3, text: '3.1 검색 50\n4.1 설명 55' },
      { page: 35, text: '1.1 준비' }, { page: 43, text: '2.1 평가' },
      { page: 50, text: '3.1 검색' }, { page: 55, text: '4.1 설명' }], 100);
    assert.equal(result.source, 'body_headings');
  }
  const isolated = await outline([{ page: 2, text: '6 CONTENTS\n1.1 준비 35\n2.1 평가 43' },
    { page: 35, text: '1.1 준비' }, { page: 43, text: '2.1 평가' }], 100);
  assert.equal(isolated.source, 'body_headings');
  assert.deepEqual(isolated.entries.map(row => row.page), [35, 43]);
  const unresolved = [{ key: '0', title: '1.1 준비', page: null, depth: 0 }];
  assert.deepEqual(linkBatchOutline(unresolved,
    [{ page: 2, text: '6 CONTENTS\n1.1 준비 35\n2.1 평가 43' }], 100), unresolved);
});
