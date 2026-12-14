import assert from 'node:assert/strict';
import test from 'node:test';
import { comicSection } from '../dist/common/protocol/study-comic/index.js';
import { buildOutlineFromSavedOcr } from '../dist/server/book-bot/outlineOcr.js';

const book = { folder: 'Fixtures', filename: '수츠케버 리스트.pdf' };
const outline = pages => buildOutlineFromSavedOcr(book, '수츠케버 리스트', 420, {
  pages: async (_book, [{ first, last }]) => pages.filter(({ page }) => page >= first && page <= last),
});

const page = (number, ...lines) => ({ page: number, text: lines.join('\n') });
const summaries = entries => entries.map(({ title, page, depth }) => [title, page, depth]);

test('recovers chapter openers and ordered sections after a damaged contents scan', async () => {
  const result = await outline([
    ...Array.from({ length: 9 }, (_, i) => page(17 + i, String(19 + i), ...(i % 2 === 0 ? ['목차'] : []))),
    page(26, '28 수츠케버 리스트', '일리야는 무엇을 보았는가?', '이번 장에서 다루는 내용', '•일리야 수츠케버가 명성을 얻기까지의 과정'),
    page(27, '291장 일리야는 무엇을 보았는가?', '본문이 이어진다.'),
    page(28, '1.1 일리야 수츠케버는 어떤 사람인가'),
    page(29, '311장 일리야는 무엇을 보았는가?', '본문이 이어진다.'),
    page(30, '1.83 순서를 깨는 손상된 번호'),
    page(31, '331장 일리야는 무엇을 보았는가?', '1.1 일리야 수츠케버는 어떤 사람인가'),
    page(34, '1.2 GPT-2 논란'),
    page(45, '참고문헌', '제1장', '[1] 이 장의 인용 자료'),
    page(47, '492장 렉스넷의 등장', '렉스넷의 등장', '이번 장에서 다루는 내용', '•인공신경망에 대한 회의론'),
    page(50, '2.1 특징 엔지니어링*'),
    page(53, '2.2 알렉스넷 이전의 회의론'),
    page(54, '2.2.1 특징 설계'),
    page(56, '2.3 이미지넷'),
    page(77, '793장 레즈넷 혁명', '레즈넷 혁명', '이번 장에서 다루는 내용', '•심층 신경망 훈련의 난제'),
    page(79, '3.1 심층 신경망 훈련의 난제'),
    page(82, '3.2 잔차 연결'),
    page(84, '참고문헌', '제3장', '[1] 잔차 연결 자료'),
    page(85, '제4장 다음 연구', '4.1 새 연구의 출발점'),
    page(286, '288 수츠케버 리스트', '안전한 초지능', '이번 장에서 다루는 내용', '•지능의 정의'),
    page(287, '9.1 기계 초지능'),
    page(298, '9.2 AI 안전성'),
    page(317, '9.3 남은 과제'),
    page(318, '9.3.7 마지막 절'),
    page(322, '324 수츠케버 리스트', '에필로그: 빠진 조각들', '일리야는 연구 초기의 이야기를 떠올렸다.'),
    page(324, '에필로그: 빠진 조각들', '9.4 번호가 붙은 에필로그 예시'),
    page(341, '343부록: 엔지니어를 위한 설계 패턴', '부록: 엔지니어를 위한 설계 패턴', '9.5 부록 예시'),
    page(343, '부록: 엔지니어를 위한 설계 패턴', '부록 본문이 이어진다.'),
    page(349, '351참고문헌', '참고문헌', '제1장', '[1] Stan Schroeder'),
    page(351, '참고문헌', '제2장', '[2] 다른 인용 자료'),
    page(405, '제8장 [1] Mind Cathedral', '8.1 참고문헌 항목'),
  ]);

  assert.equal(result.source, 'body_headings');
  assert.deepEqual(summaries(result.entries), [
    ['1장 일리야는 무엇을 보았는가?', 26, 0], ['1.1 일리야 수츠케버는 어떤 사람인가', 28, 1], ['1.2 GPT-2 논란', 34, 1],
    ['2장 렉스넷의 등장', 47, 0], ['2.1 특징 엔지니어링*', 50, 1], ['2.2 알렉스넷 이전의 회의론', 53, 1],
    ['2.2.1 특징 설계', 54, 2], ['2.3 이미지넷', 56, 1],
    ['3장 레즈넷 혁명', 77, 0], ['3.1 심층 신경망 훈련의 난제', 79, 1], ['3.2 잔차 연결', 82, 1],
    ['4장 다음 연구', 85, 0], ['4.1 새 연구의 출발점', 85, 1],
    ['9장 안전한 초지능', 286, 0], ['9.1 기계 초지능', 287, 1], ['9.2 AI 안전성', 298, 1],
    ['9.3 남은 과제', 317, 1], ['9.3.7 마지막 절', 318, 2],
    ['에필로그: 빠진 조각들', 322, 0], ['부록: 엔지니어를 위한 설계 패턴', 341, 0], ['참고문헌', 349, 0],
  ]);
  assert.equal(new Set(result.entries.map(entry => entry.key)).size, result.entries.length);
  const lastSection = result.entries.findIndex(({ title }) => title === '9.3.7 마지막 절');
  assert.equal(comicSection(result.entries, lastSection, 420)?.last, 321);
});

test('body fallback ignores a corroborated glued page number and bibliographic headings', async () => {
  const result = await outline([
    page(26, '28 수츠케버 리스트', '첫 장 도입'),
    page(27, '291장 일리야는 무엇을 보았는가?'),
    page(28, '1.1 인물 소개'),
    page(29, '311장 일리야는 무엇을 보았는가?'),
    page(30, '32 수츠케버 리스트', '본문'),
    page(34, '1.2 연구 과정'),
    page(35, '제8장 [1] Mind Cathedral'),
    page(36, '서술에 적힌 참고문헌은 이 장에서도 유용하다.'),
    page(37, '1.3 후속 연구'),
    page(349, '351참고문헌', '참고문헌', '제1장', '[1] Stan Schroeder'),
    page(350, '제2장 참고 자료'),
  ]);

  assert.equal(result.source, 'body_headings');
  assert.deepEqual(summaries(result.entries), [['1.1 인물 소개', 28, 0], ['1.2 연구 과정', 34, 0], ['1.3 후속 연구', 37, 0]]);
});

test('body fallback resumes ordinary chapters after their predecessors’ references', async () => {
  const result = await outline([
    page(30, '제1장 첫 장', '1.1 첫 장의 주제'),
    page(35, '참고문헌', '제1장', '[1] 이 장의 인용 자료'),
    page(36, '제2장 인용 목록 표제', '[2] 다른 인용 자료'),
    page(37, '제3장 [3] 이어지는 인용'),
    page(40, '제2장 둘째 장'),
    page(43, '2.1 둘째 장의 주제'),
    page(44, '2.2 연구 과정'),
    page(45, '참고문헌', '[1] 이 장의 인용 자료'),
    page(46, '제3장 셋째 장',
      '새 연구에 사용할 자료를 마련하고 결과를 분석하는 과정부터 차례대로 살펴본다.',
      '비교할 기준을 먼저 정하면 다른 사람이 같은 자료로 분석 결과를 확인하기 쉬워진다.'),
    page(48, '참고문헌', '[1] 마지막 인용 자료'),
    page(49, '제4장 참고 자료'),
  ]);

  assert.equal(result.source, 'body_headings');
  assert.deepEqual(summaries(result.entries), [
    ['제1장 첫 장', 30, 0], ['1.1 첫 장의 주제', 30, 1],
    ['제2장 둘째 장', 40, 0], ['2.1 둘째 장의 주제', 43, 1], ['2.2 연구 과정', 44, 1],
    ['제3장 셋째 장', 46, 0],
  ]);
});

test('a chapter introduction cannot supply a number from a single uncorroborated section', async () => {
  const result = await outline([
    page(26, '제목이 있는 여는 쪽', '이번 장에서 다루는 내용'),
    page(28, '1.1 인물 소개'),
    page(47, '또 하나의 여는 쪽', '이번 장에서 다루는 내용'),
    page(50, '2.1 다음 주제'),
    page(53, '2.2 평가'),
  ]);

  assert.equal(result.source, 'body_headings');
  assert.deepEqual(summaries(result.entries), [['1.1 인물 소개', 28, 0], ['2.1 다음 주제', 50, 0], ['2.2 평가', 53, 0]]);
});

test('unmarked printed contents and part lists cannot supply fallback headings', async () => {
  const result = await outline([
    page(16, '지은이 소개     4', '1장 데이터 탐색',
      '1.1 표본의 의미                28', '1.2 표본 추출                31',
      '1.3 결과 비교                36', '1.4 결과 평가                39', '16'),
    page(17, '2장 모형 선택',
      '2.1 후보 찾기                46', '2.2 모형 평가                47',
      '2.3 결과 해석                50', '2.4 편향 확인                51', '17'),
    page(26, '데이터와 모형', '1장 I', '2장 모형 선택', '3장 적합도'),
    page(27, '데이터 탐색', '표본을 비교하는 방법을 알아본다.', '1장데이터탐색  27'),
    page(28, '1.1 표본의 의미', '같은 관측을 묶는 방법을 살펴본다.'),
    page(29, '1.2 표본 추출', '추출한 데이터를 확인한다.', '1장 데이터 탐색 29'),
    page(31, '1.3 결과 비교', '두 값을 비교한다.', '1장 데이터 탐색 31'),
    page(45, '2장 모형 선택', '3장 적합도', '4장 검증'),
    page(46, '모영선댁', '모형의 성능을 검토한다.', '2장 모형 선택 46'),
    page(47, '2.1 후보 찾기', '후보를 검색하는 방법을 설명한다.'),
    page(48, '2.2 모형 평가', '같은 자료로 비교한다.', '2장 모형 선택 48'),
    page(49, '이 절에서는 자료를 분류한다.', '1장 데이터 탐색에서 살펴보았듯이 자료의 영향을 확인할 수 있',
      '다. 모형 선택에도 같은 기준을 적용한다.', '2장 모형 선택 49'),
    page(50, '2.3 결과 해석', '평가 결과를 판독한다.', '2장 모형 선택 50'),
  ]);

  assert.equal(result.source, 'body_headings');
  assert.deepEqual(summaries(result.entries), [
    ['1장 데이터 탐색', 27, 0], ['1.1 표본의 의미', 28, 1], ['1.2 표본 추출', 29, 1], ['1.3 결과 비교', 31, 1],
    ['2장 모형 선택', 46, 0], ['2.1 후보 찾기', 47, 1], ['2.2 모형 평가', 48, 1], ['2.3 결과 해석', 50, 1],
  ]);
});

test('running chapter footers never create a chapter entry without body evidence', async () => {
  const result = await outline([
    page(70, '제1장 프로토콜 15', '1.1 첫 규칙', '1장 프로토콜 15  68'),
    page(71, '1.2 둘째 규칙', '1장 프로토콜 15  69'),
    page(72, '본문이 이어진다.', '1장 프로토콜 15  70', 'IS'),
    page(73, '1.3 셋째 규칙', '1장 프로토콜 15  71', '6', '+'),
    page(74, '본문이 이어진다.', '2장 전환  72'),
    page(75, '본문이 이어진다.', '2장 전환  73'),
  ]);

  assert.deepEqual(summaries(result.entries), [
    ['제1장 프로토콜 15', 70, 0], ['1.1 첫 규칙', 70, 1], ['1.2 둘째 규칙', 71, 1], ['1.3 셋째 규칙', 73, 1],
  ]);
});
