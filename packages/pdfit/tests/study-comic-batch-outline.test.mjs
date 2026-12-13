import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOutlineFromSavedOcr } from '../dist/server/book-bot/outlineOcr.js';

const book = { folder: 'Fixtures', filename: '학습 안내서.pdf' };
const outline = (pages, total = 40) => buildOutlineFromSavedOcr(book, '학습 안내서', total, {
  pages: async (_book, [{ first, last }]) => pages.filter(({ page }) => page >= first && page <= last),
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
