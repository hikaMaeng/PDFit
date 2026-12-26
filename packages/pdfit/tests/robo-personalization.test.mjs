import test from 'node:test';
import assert from 'node:assert/strict';
import { generateRoboIdea } from '../dist/server/book-bot/robo/idea.js';
import { nextTurn, quizDraft, quizPrompt, quizReview } from '../dist/server/book-bot/robo/quiz.js';
import { quizPlan } from '../dist/server/book-bot/robo/quizPlan.js';
import { companionPrompt, cluePassage, rankIdeas, REVIEW, reviewPrompt } from '../dist/server/book-bot/robo/voice.js';

const sampleQuiz = { choices: ['다음 달', '같은 달', '작년 전체'], correct: 1, explanation: '행사가 같은 달이어야 행사 효과를 구별할 수 있어.' };
const sales = '행사는 매년 같은 달에 열린다. 같은 달의 매출을 비교하면 계절의 영향을 줄일 수 있다. 환불은 영수증이 있을 때만 받는다. '.repeat(3);
const idea = (id, text = '이런 뜻이네 ' + id + '.') => ({ id: String(id), page: 1, text, meta: {}, dismissed: false });
const asked = (id, extra = {}) => ({ ...idea(id, '어느 달과 비교할까?'), quiz: sampleQuiz, ...extra });
const trial = (id, first, extra = {}) => ({ id: String(id), page: 1, text: '어느 달과 비교할까?', clue: '같은 달', level: 1, form: 'case',
  correct: 1, choices: sampleQuiz.choices, first, retired: false, reasons: [], ...extra });
const guide = (id, scope, when, by, text = '지시 ' + id) => ({ id: String(id), scope, when, by, do: text, why: '', used: 0, good: 0, bad: 0 });

/** Runs one generation against fakes. `reply(kind, data, system)` answers as the model; every request is recorded. */
async function generate(t, options) {
  const { language = 'ko', page = 1, recent = [], guides = [], trials = [], pages = () => sales, count = 3, reply } = options;
  t.mock.method(Math, 'random', () => .5);
  const calls = [], saved = [];
  const result = await generateRoboIdea({
    resolveModel: async () => ({ model: 'test', baseUrl: 'http://example.test/v1' }),
    ocr: { pdfPageCount: async () => count, readReferencePage: async (_f, _n, i) => pages(i + 1) },
    store: {
      source: async () => ({ title: '매출', outline: [{ title: '비교', page: 1 }] }),
      clips: async () => [{ page: 1, comment: '메모' }], comments: async () => [{ body: '의견' }],
      feedback: 'feedback' in options ? options.feedback : { guides: async () => guides, quizTrials: async () => trials },
      robo: { recent: async () => recent, excerpts: async () => [],
        save: async (_book, at, draft) => { saved.push({ page: at, ...draft }); return { id: '99', page: at, text: draft.text }; } },
    },
    request: async (_url, init) => {
      const payload = JSON.parse(init.body);
      for (const key of ['max_tokens', 'max_completion_tokens', 'max_output_tokens']) assert.ok(!(key in payload));
      const system = payload.messages[0].content;
      const data = JSON.parse(payload.messages[1].content);
      const kind = system.startsWith('Create one quick reading quiz') ? 'quiz' : system.startsWith('Solve the quiz') ? 'quizReview'
        : system.startsWith(REVIEW) ? 'review' : 'line';
      calls.push({ kind, system, data, body: init.body });
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply(kind, data, system, calls.length)) } }] });
    },
  }, { folder: 'a', filename: 'sales.pdf' }, { page, language });
  return { calls, saved, result };
}

test('the quiz level follows first answers and explicit reasons, one step per quiz', () => {
  assert.deepEqual(quizPlan([], []), { level: 1, form: 'case', interval: 4, retry: null });
  const level = (...trials) => quizPlan(trials.map((row, i) => ({ ...row, id: String(i + 1) })), []).level;
  const right = trial(0, 1), wrong = trial(0, 0), skipped = trial(0, null);
  assert.equal(level(right), 1);
  assert.equal(level(right, right), 2);
  // The run restarts after a step: the third correct answer is the first one at the new level.
  assert.equal(level(right, right, right), 2);
  assert.equal(level(right, right, right, right), 3);
  assert.equal(level(right, right, right, right, right, right), 3);
  assert.equal(level(right, right, wrong), 1);
  assert.equal(level(wrong), 1);
  // A wrong answer breaks the run. An unanswered quiz does not.
  assert.equal(level(right, wrong, right), 1);
  assert.equal(level(right, skipped, right), 2);
  // The explicit reason decides, whatever the answer was.
  assert.equal(level(right, right, trial(0, 1, { reasons: ['hard'] })), 1);
  assert.equal(level(trial(0, 0, { reasons: ['obvious'] })), 2);
  assert.equal(level(trial(0, null, { reasons: ['obvious'] }), trial(0, null, { reasons: ['obvious'] })), 3);
  assert.equal(level(right, trial(0, 1, { reasons: ['obvious'] }), right), 2);
  assert.equal(level(right, right, trial(0, 1, { reasons: ['hard', 'obvious'] })), 1);
  // A retry never moves the level and does not count as one of the two correct answers.
  assert.equal(level(right, right, trial(0, 0, { retryOf: '1' })), 2);
  assert.equal(level(right, trial(0, 1, { retryOf: '1' })), 1);
  // A truncated list continues from the level its oldest quiz was written at.
  assert.equal(level(trial(0, 1, { level: 3 }), trial(0, 0, { level: 3 })), 2);
});

test('unanswered quizzes change the form and widen the interval until one is answered', () => {
  const plan = (...firsts) => quizPlan(firsts.map((first, i) => trial(i + 1, first)), []);
  assert.equal(plan(null).form, 'case');
  assert.equal(plan(null, null).form, 'spot');
  assert.equal(plan(null, 1, null).form, 'case');
  assert.equal(plan(null, null, null).form, 'spot');
  assert.deepEqual([plan(null, null, null, null).form, plan(null, null, null, null).interval], ['predict', 8]);
  assert.equal(plan(null, null, null, null, null, null).form, 'case');
  assert.equal(plan(null, null, null).interval, 4);
  assert.equal(plan(null, null, null, null, 0).interval, 4);
  assert.equal(plan(1, null, null, null, null).interval, 8);
  assert.equal(plan(null, null, null, null).level, 1);

  const history = [idea(9), idea(8), idea(7), idea(6), asked(5), idea(4)];
  assert.equal(nextTurn(history, true), 'quiz');
  assert.equal(nextTurn(history, true, 8), 'question');
  assert.equal(nextTurn([idea(13), idea(12), idea(11), idea(10), ...history], true, 8), 'quiz');
  assert.equal(nextTurn([asked(10), ...history], true, 8), 'idea');
});

test('a quiz missed on its first answer is asked again once, after six more bubbles', () => {
  const missed = trial(10, 0);
  const after = n => Array.from({ length: n }, (_, i) => idea(10 + n - i));
  assert.equal(quizPlan([missed], after(5)).retry, null);
  assert.equal(quizPlan([missed], [...after(6), asked(10)]).retry, missed);
  // Dismissed bubbles count as bubbles, but a quiz that was dismissed or asked again is over, however long ago.
  assert.equal(quizPlan([missed], after(6).map(row => ({ ...row, dismissed: true }))).retry, missed);
  const retired = { ...missed, retired: true };
  assert.equal(quizPlan([retired], after(32)).retry, null);
  for (const row of [trial(10, 1), trial(10, null), trial(10, 0, { clue: undefined }), trial(10, 0, { reasons: ['wrong'] }),
    trial(10, 0, { reasons: ['offtopic'] })]) assert.equal(quizPlan([row], after(6)).retry, null);
  const later = trial(12, 2);
  assert.equal(quizPlan([missed, later], after(9)).retry, missed);
  // The next missed quiz waits for its own six bubbles.
  assert.equal(quizPlan([retired, trial(13, 1, { retryOf: '10' }), later], after(9).slice(0, 5)).retry, null);
  assert.equal(quizPlan([retired, trial(13, 1, { retryOf: '10' }), later], after(9).slice(0, 6)).retry, later);
});

const lines = {
  ko: { idea: '작년 같은 달 장부를 옆에 펴 두면 행사 덕인지 계절 덕인지 갈리겠네.', question: '행사가 없던 해의 같은 달 장부를 본다면 뭘 먼저 비교하고 싶어?' },
  en: { idea: 'Lay last year\'s ledger for that month beside this one and the season drops out.',
    question: 'Which would you check first in last year\'s ledger for that month, the season or the event?' },
};
const histories = {
  idea: [],
  question: [{ ...idea(3, '영수증이 없으면 환불 창구에서 돌아서야겠네.') }, { ...asked(2) }],
};
const plainReply = (language, turn) => kind => kind === 'line' ? { notice: { clue: '같은 달', line: lines[language][turn] } } : { pick: 1, gain: 'decision' };

test('unguided lines and questions use the same passage and send each clue to review', async t => {
  for (const language of ['ko', 'en']) for (const turn of ['idea', 'question']) {
    const { calls, saved } = await generate(t, { language, recent: histories[turn], reply: plainReply(language, turn) });
    const [writer, review] = calls;
    assert.deepEqual(calls.map(c => c.kind), ['line', 'review']);
    assert.equal(writer.system, companionPrompt(language, writer.data.previous, turn === 'question'));
    assert.equal(review.system, REVIEW);
    for (const { data } of calls) {
      assert.equal(data.current, sales.trim());
      assert.equal(data.focus, writer.data.focus);
      for (const key of ['guides', 'clips', 'comments', 'excerpts', 'chapters', 'section', 'book']) assert.ok(!(key in data));
    }
    assert.deepEqual(review.data.candidates, [{ clue: '같은 달', line: lines[language][turn] }]);
    assert.deepEqual(saved, [{ page: 1, text: lines[language][turn], meta: { voice: 'notice', clue: '같은 달' } }]);
  }
  // Lines that apply to quizzes only do not touch a line request.
  const quizOnly = await generate(t, { guides: [guide(4, 'book', 'quiz', 'reader')], reply: plainReply('ko', 'idea') });
  const plain = await generate(t, { reply: plainReply('ko', 'idea') });
  assert.deepEqual(quizOnly.calls.map(c => c.body), plain.calls.map(c => c.body));
  assert.equal(companionPrompt('ko', [], false, false), companionPrompt('ko', []));
  assert.equal(reviewPrompt(false), REVIEW);
});

test('a failed reader-card read is logged and generation goes on as before', async t => {
  const plain = await generate(t, { reply: plainReply('ko', 'idea') });
  const warn = t.mock.method(console, 'warn', () => {});
  for (const feedback of [
    { guides: async () => { throw new Error('relation "book_robo_guides" does not exist'); }, quizTrials: async () => [] },
    { guides: async () => [guide(1, 'book', 'all', 'reader')], quizTrials: () => { throw new TypeError('down'); } },
    undefined,
  ]) {
    const { calls, saved } = await generate(t, { feedback, reply: plainReply('ko', 'idea') });
    assert.deepEqual(calls.map(c => c.body), plain.calls.map(c => c.body));
    assert.equal(saved.length, 1);
  }
  assert.equal(warn.mock.callCount(), 3);
  assert.ok(warn.mock.calls.every(call => !/book_robo_guides/.test(call.arguments.join(' '))));
});

test('a short explanation stays on its page even when another page is long enough for a quiz', async t => {
  const text = '같은 달의 매출을 비교하면 계절의 영향을 줄일 수 있다.';
  const line = '계절의 영향을 줄이려고 매출을 비교할 때 같은 달을 고르는 거야.';
  const { calls, saved } = await generate(t, { pages: n => n === 1 ? text : sales, reply: kind =>
    kind === 'line' ? { notice: { clue: '계절의 영향을 줄일', line } } : { pick: 1, gain: 'explain' } });
  assert.deepEqual(calls.map(c => c.data.current), [text, text]);
  assert.equal(saved[0].page, 1);
  assert.equal(saved[0].text, line);
});

test('a failed quiz cannot leak its notes or other pages into a line or its review', async t => {
  const { calls, saved } = await generate(t, { recent: [idea(1)], reply: kind =>
    kind === 'quiz' ? {} : plainReply('ko', 'idea')(kind) });
  assert.deepEqual(calls.map(c => c.kind), ['quiz', 'line', 'review']);
  assert.equal(calls[0].data.comments[0], '의견');
  for (const { data } of calls.slice(1)) {
    assert.equal(data.current, sales.trim());
    assert.ok(!('comments' in data || 'clips' in data || 'excerpts' in data));
  }
  assert.equal(saved[0].page, 1);
});

test('a real term in an unrelated story is not enough to pass review', async t => {
  const story = '영수증 하나 때문에 내일 사장님한테 구박받을지도 몰라.';
  const explanation = '환불을 받으려면 구매를 증명할 영수증이 필요해.';
  const { calls, saved } = await generate(t, { reply: (kind, data, system, n) => {
    if (kind === 'line') return { notice: { clue: '영수증이 있을 때만', line: n === 1 ? story : explanation } };
    assert.match(system, /A matching word alone is insufficient/);
    return data.candidates[0].line === story ? { pick: 0, reason: 'accuracy' } : { pick: 1, gain: 'explain' };
  } });
  assert.deepEqual(calls[2].data.rejected, [story]);
  assert.match(calls[2].system, /Check the line against its clue in current/);
  assert.deepEqual(saved.map(row => row.text), [explanation]);
});

test('a navigation page without a passage does not turn the title into a claim', async t => {
  const { calls, saved } = await generate(t, { pages: () => '목차', reply: () => assert.fail('no evidence') });
  assert.deepEqual(calls, []);
  assert.deepEqual(saved, []);
});

const cards = [
  guide(5, 'reader', 'all', 'robo'), guide(7, 'reader', 'line', 'reader'), guide(3, 'book', 'quiz', 'robo'),
  guide(12, 'book', 'line', 'robo', '본문에 예외 조건이 있으면 그 조건 때문에 결과가 뒤집히는 장면을 만들어'),
  guide(9, 'book', 'all', 'reader'), ...Array.from({ length: 9 }, (_, i) => guide(21 + i, 'reader', 'line', 'robo')),
];

test('guides reach the writer and the reviewer, survive a redraft and the followed one is stored', async t => {
  const a = lines.ko.idea, b = '영수증 사진을 찍어 두면 환불 창구에서 말이 짧아지겠네.', c = '계절 탓만 하던 사장님이 행사 달을 옮기자 핑계가 사라졌어.';
  const draft = { notice: { clue: '같은 달', line: a, used: ['c9', 'c12'] }, try: { clue: '영수증', line: b, used: ['c99'] }, play: { clue: '계절', line: c, used: ['c9'] } };
  let reviews = 0;
  const { calls, saved } = await generate(t, { guides: cards, reply: (kind, data) => kind === 'line' ? draft
    : reviews++ ? { pick: data.candidates.findIndex(item => item.line === a) + 1, gain: 'decision' } : { pick: 0, reason: 'style' } });
  assert.deepEqual(calls.map(call => call.kind), ['line', 'review', 'line', 'review']);
  const sent = ['c9', 'c12', 'c7', 'c5', 'c21', 'c22', 'c23', 'c24', 'c25', 'c26', 'c27', 'c28', 'c29'];
  for (const call of calls) {
    assert.deepEqual(call.data.guides.map(item => item.id), sent);
    assert.deepEqual(call.data.guides[1], { id: 'c12', do: cards[3].do });
    assert.deepEqual(call.data.guides.filter(item => item.must).map(item => item.id), ['c9', 'c7'], 'the reader\'s own lines');
  }
  for (const writer of [calls[0], calls[2]]) {
    assert.match(writer.system, /\[이 친구에게 맞추기\]/);
    assert.equal(writer.system.match(/\{"notice"/g).length, 1);
    assert.equal(writer.system.match(/JSON만 출력해/g).length, 1);
    assert.match(writer.system, /"used":\["지킨 id"\]\}\}/);
    assert.ok(writer.system.startsWith(companionPrompt('ko', []).split('\n').slice(0, -2).join('\n')));
  }
  assert.match(calls[2].system, /Try a different approach/);
  assert.deepEqual(calls[2].data.rejected.sort(), [a, b, c].sort());
  for (const review of [calls[1], calls[3]]) {
    assert.ok(review.system.startsWith(REVIEW) && review.system.includes('This request has guides'));
    // Every grounded candidate reaches the reviewer. A guide that was not sent is dropped.
    assert.deepEqual([...review.data.candidates].sort((x, y) => x.line.localeCompare(y.line)),
      [{ ...draft.notice }, { ...draft.try, used: [] }, { ...draft.play }].sort((x, y) => x.line.localeCompare(y.line)));
  }
  assert.deepEqual(saved, [{ page: 1, text: a, meta: { voice: 'notice', clue: '같은 달', used: ['9', '12'] } }]);

  const english = companionPrompt('en', [], false, true);
  assert.equal(english.match(/Return only JSON/g).length, 1);
  assert.match(english, /\[Fit this friend\][\s\S]*"used":\["kept id"\]\}\}\.\nclue is a short exact phrase/);
});

test('ranking keeps a guided candidate in its scored place and ignores a malformed used', () => {
  const evidence = { book: '매출', current: sales, excerpts: [], chapters: [], sparse: false, previous: [] };
  const rank = (used, seed) => rankIdeas(JSON.stringify({
    notice: { clue: '같은 달', line: lines.ko.idea, used }, play: { clue: '계절', line: '계절 탓만 하던 사장님이 행사 달을 옮기자 핑계가 사라졌어.' },
  }), 'ko', evidence, seed, 'idea', ['c12']);
  for (const seed of [0, 1]) {
    assert.deepEqual(rank('c12', seed).map(item => item.voice), rank(undefined, seed).map(item => item.voice));
    assert.deepEqual(rank(['c12'], seed).find(item => item.voice === 'notice').used, ['c12']);
  }
  for (const used of [12, [12, 'c1'], { id: 'c12' }, 'c1', '', null]) assert.deepEqual(rank(used, 0).find(item => item.voice === 'notice').used, []);
  for (const used of [' c12 ', ['c12', 'c12']]) assert.deepEqual(rank(used, 0).find(item => item.voice === 'notice').used, ['c12']);
});

const quizReply = { question: '행사 효과를 보려면 작년의 어느 기간과 매출을 비교할까?', clue: '같은 달', answer: '같은 달',
  traps: ['다음 달', '작년 전체'], explanation: sampleQuiz.explanation };
const quizFeedback = ['다음 달에는 계절이 바뀔 수 있어.', sampleQuiz.explanation, '연간 매출에는 행사가 없던 달도 섞여.'];

test('a quiz carries its level, form, followed guide and the condition each trap misses', async t => {
  const run = (extra, guides = cards) => generate(t, { recent: [idea(1)], guides,
    reply: kind => kind === 'quiz' ? { ...quizReply, ...extra } : { pick: 2, feedback: quizFeedback } });
  const { calls, saved } = await run({ missed: ['계절이 바뀌어', ' 행사 없는 달이 섞여 '], used: ['c9', 'c3'] });
  assert.deepEqual(calls.map(call => call.kind), ['quiz', 'quizReview']);
  const [writer, reviewer] = calls;
  assert.match(writer.system, /\[이번 퀴즈\]\n이번 값은 level=1, form=case이야\./);
  assert.equal(writer.system.match(/Return JSON only/g).length, 1);
  assert.match(writer.system, /"missed":\["\.\.\.","\.\.\."\],"used":\["지킨 id"\],"explanation":"\.\.\."\}\.$/);
  assert.ok(!/retry/.test(writer.system) && /Avoid the topics of previous/.test(writer.system));
  assert.deepEqual(writer.data.guides.map(item => item.id), ['c9', 'c3', 'c5']);
  assert.equal(reviewer.system, quizReview('case'));
  assert.equal(reviewer.data.form, 'case');
  assert.ok(!('guides' in reviewer.data) && !('retry' in reviewer.data));
  assert.deepEqual(saved, [{ page: 1, text: quizReply.question, quiz: { ...sampleQuiz, feedback: quizFeedback },
    meta: { level: 1, form: 'case', clue: '같은 달', used: ['9', '3'], missed: ['계절이 바뀌어', null, '행사 없는 달이 섞여'] } }]);

  // Missing or malformed notes never cost a good quiz.
  for (const extra of [{}, { missed: '계절', used: 3 }, { missed: ['하나'], used: 'c12' }, { missed: ['', '둘'], used: [] },
    { missed: [1, 2], used: ['c4'] }, { missed: ['<tool_call>', '둘'], used: 'c77' }]) {
    assert.deepEqual((await run(extra)).saved[0].meta, { level: 1, form: 'case', clue: '같은 달' });
  }
  const bare = (await run({}, [])).calls[0];
  assert.ok(!/used|guides/.test(bare.system) && !('guides' in bare.data));
  assert.match(bare.system, /\[이번 퀴즈\]/);
  assert.match(quizPrompt('en', { level: 3, form: 'predict' }), /\[This quiz\]\nThis time level=3 and form=predict\./);
});

test('a spot quiz asks for the misreading and the reviewer is told so', async t => {
  const spot = { clue: '같은 달', question: '가게 규칙을 두고 세 사람이 한 말 중 본문을 잘못 이해한 건 뭘까?', answer: '행사 달이 달라도 매출만 보면 돼',
    traps: ['같은 달끼리 견줘야 계절 영향이 줄어', '영수증이 없으면 환불은 못 받아'], missed: ['같은 달 비교', '영수증 조건'],
    explanation: '달이 다르면 계절 차이가 매출에 섞여 버려.' };
  const feedback = ['이 말은 맞아, 같은 달이라야 계절 영향이 줄거든.', '달이 다르면 계절 차이가 매출에 섞여 버려.', '이것도 맞아, 환불에는 영수증이 꼭 있어야 해.'];
  const recent = [idea(10), idea(9), idea(8), idea(7), asked(6), idea(5), idea(4), asked(3)];
  const { calls, saved } = await generate(t, { recent, trials: [trial(3, null), trial(6, null)],
    reply: kind => kind === 'quiz' ? spot : { pick: 2, feedback } });
  const [writer, reviewer] = calls;
  assert.match(writer.system, /level=1, form=spot이야/);
  assert.match(writer.system, /answer is the one statement that misreads the passage/);
  assert.match(writer.system, /question must be ONE sentence/);
  assert.ok(!/Exactly one choice must follow from the passage/.test(writer.system));
  assert.match(writer.system, /그 말이 제대로 짚은 조건/);
  assert.equal(reviewer.system, quizReview('spot'));
  assert.match(reviewer.system, /which of the three statements misreads the passage/);
  assert.ok(!/Choose the unique valid option|For the right option/.test(reviewer.system));
  assert.equal(reviewer.data.form, 'spot');
  assert.deepEqual(reviewer.data.choices, [spot.traps[0], spot.answer, spot.traps[1]]);
  assert.deepEqual(saved[0].meta, { level: 1, form: 'spot', clue: '같은 달', missed: ['같은 달 비교', null, '영수증 조건'] });
  assert.equal(saved[0].quiz.correct, 1);
  assert.equal(quizReview('predict'), quizReview('case'));
});

const origin = '행사는 매년 같은 달에 열린다. 같은 달의 매출을 비교하면 계절의 영향을 줄일 수 있다. '.repeat(4);
const elsewhere = '배송은 주문한 다음 날 출발한다. 섬 지역은 배편이 있는 날에만 물건이 나간다. '.repeat(4);
const missedQuiz = trial(10, 0, { page: 2, text: quizReply.question });
const sinceMissed = [17, 16, 15, 14, 13, 12, 11].map(id => ({ ...idea(id), page: 5 }));
const again = { clue: '같은 달', question: '가게가 올해 행사를 7월로 옮겼다면 작년 어느 달 매출과 견줘야 할까?', answer: '작년 7월',
  traps: ['작년 6월', '작년 한 해 평균'], missed: ['행사 달이 같아야 해', '행사 없는 달이 섞여'], explanation: '행사 달이 같아야 계절 차이가 빠져.' };
const againFeedback = ['6월은 행사 달이 아니라서 계절이 달라.', '평균에는 행사가 없던 달도 섞여 버려.', '같은 7월끼리 봐야 행사 효과만 남아.'];

test('a missed quiz is asked again from its own page and saved there with a link to the original', async t => {
  const { calls, saved } = await generate(t, { page: 5, count: 6, recent: sinceMissed, trials: [missedQuiz],
    pages: n => n === 2 ? origin : elsewhere, reply: kind => kind === 'quiz' ? again : { pick: 3, feedback: againFeedback } });
  assert.deepEqual(calls.map(call => call.kind), ['quiz', 'quizReview']);
  const [writer, reviewer] = calls;
  assert.match(writer.system, /retry는 친구가 전에 놓친 문제야\. retry\.question과 같은 조건을 다른 상황으로 다시 물어/);
  assert.ok(!/Avoid the topics of previous/.test(writer.system));
  assert.deepEqual(writer.data.retry, { question: quizReply.question, choice: '다음 달' });
  assert.equal(writer.data.page, 2);
  assert.ok(writer.data.current.includes('같은 달') && !writer.data.current.includes('배송'));
  assert.match(writer.data.focus, /같은 달/);
  assert.deepEqual(writer.data.previous, []);
  assert.equal(reviewer.system, quizReview('case', true));
  assert.ok(!/a copy of previous/.test(reviewer.system) && /repeats retry\.question/.test(reviewer.system));
  assert.deepEqual(reviewer.data.retry, { question: quizReply.question });
  assert.deepEqual(reviewer.data.previous, []);
  assert.deepEqual(saved, [{ page: 2, text: again.question, quiz: { choices: [...again.traps, again.answer], correct: 2,
    explanation: againFeedback[2], feedback: againFeedback },
    meta: { level: 1, form: 'case', clue: '같은 달', retryOf: '10', missed: ['행사 달이 같아야 해', '행사 없는 달이 섞여', null] } }]);
});

test('a retry that copies the original or reuses the chosen trap gives way to an ordinary quiz, then an observation', async t => {
  for (const copy of [{ ...again, question: quizReply.question }, { ...again, traps: ['다음 달', '작년 한 해 평균'] }]) {
    const { calls, saved, result } = await generate(t, { page: 5, count: 6, recent: sinceMissed, trials: [missedQuiz],
      pages: n => n === 2 ? origin : elsewhere, reply: (_kind, _data, _system, n) => n === 1 ? copy : {} });
    assert.deepEqual(calls.map(call => call.kind), ['quiz', 'quiz', 'line']);
    assert.ok('retry' in calls[0].data && !('retry' in calls[1].data));
    assert.equal(calls[1].data.page, 5);
    assert.match(calls[1].system, /Avoid the topics of previous/);
    assert.ok(!/retry/.test(calls[1].system));
    assert.ok(calls[1].data.current.includes('배송'));
    assert.equal(result, null);
    assert.equal(saved.length, 0);
  }
  const evidence = { book: '매출', current: origin, excerpts: [], chapters: [], sparse: false, previous: [] };
  const spec = { level: 1, form: 'case', retry: { id: '10', question: quizReply.question, choice: '다음 달' } };
  assert.equal(quizDraft(JSON.stringify(again), 'ko', evidence, 17, spec).meta.retryOf, '10');
  assert.throws(() => quizDraft(JSON.stringify({ ...again, question: quizReply.question }), 'ko', evidence, 17, spec));
  // Outside a retry the same question is an ordinary repeat of a previous bubble.
  assert.throws(() => quizDraft(JSON.stringify(again), 'ko', { ...evidence, previous: [again.question] }, 17, { level: 1, form: 'case' }));
});

test('a retry whose page or clue is gone becomes an ordinary quiz on the page being read', async t => {
  const gone = [n => n === 2 ? null : elsewhere, n => n === 2 ? '목차\n' + '1장 .... 3\n'.repeat(20) : elsewhere,
    n => n === 2 ? '행사 일정은 해마다 달라지고 매출 비교는 따로 하지 않는다. '.repeat(5) : elsewhere];
  for (const pages of gone) {
    const { calls } = await generate(t, { page: 5, count: 6, recent: sinceMissed, trials: [missedQuiz], pages, reply: () => ({}) });
    assert.equal(calls[0].kind, 'quiz');
    assert.ok(!('retry' in calls[0].data) && calls[0].data.page === 5);
    assert.ok(!/retry/.test(calls[0].system));
  }
  const beyond = await generate(t, { page: 1, count: 1, recent: sinceMissed, trials: [missedQuiz], reply: () => ({}) });
  assert.ok(!('retry' in beyond.calls[0].data));
  assert.equal(cluePassage('가지의 겨울 눈이 봄을 준비한다. 다음 문장이다.', '가지의 겨울눈', 'ko').focus, '가지의 겨울 눈이 봄을 준비한다.');
  assert.equal(cluePassage('x'.repeat(4000) + '. 같은 달에 연다.', '같은 달', 'ko').current.length, 2600);
  assert.equal(cluePassage(origin, '없는 구절', 'ko'), null);
});
