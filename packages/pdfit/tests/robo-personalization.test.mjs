import test from 'node:test';
import assert from 'node:assert/strict';
import { sectionPath } from '../dist/server/book-bot/robo/selection.js';
import { generateRoboIdea } from '../dist/server/book-bot/robo/idea.js';
import { quizDraft, quizPrompt } from '../dist/server/book-bot/robo/quiz.js';
import { quizPlan } from '../dist/server/book-bot/robo/quizPlan.js';
import { cluePassage, rankIdeas } from '../dist/server/book-bot/robo/voice.js';

const sampleQuiz = { choices: ['다음 달', '같은 달', '작년 전체'], correct: 1, explanation: '행사가 같은 달이어야 행사 효과를 구별할 수 있어.' };
const sales = '행사는 매년 같은 달에 열린다. 같은 달의 매출을 비교하면 계절의 영향을 줄일 수 있다. 환불은 영수증이 있을 때만 받는다. '.repeat(3);
const idea = (id, text = '이런 뜻이네 ' + id + '.') => ({ id: String(id), page: 1, text, meta: {}, dismissed: false });
const asked = (id, extra = {}) => ({ ...idea(id, '어느 달과 비교할까?'), quiz: sampleQuiz, ...extra });
const trial = (id, first, extra = {}) => ({ id: String(id), page: 1, text: '어느 달과 비교할까?', clue: '같은 달', level: 1, form: 'case',
  correct: 1, choices: sampleQuiz.choices, first, retired: false, reasons: [], ...extra });
const guide = (id, scope, when, by, text = '지시 ' + id) => ({ id: String(id), scope, when, by, do: text, why: '', used: 0, good: 0, bad: 0 });

async function generate(t, options) {
  const { language = 'ko', page = 1, recent = [], guides = [], trials = [], pages = () => sales, count = 3, reply } = options;
  t.mock.method(Math, 'random', () => .5);
  const calls = [], saved = [], reads = [];
  const result = await generateRoboIdea({
    resolveModel: async () => ({ model: 'test', baseUrl: 'http://example.test/v1' }),
    ocr: { pdfPageCount: async () => count, readReferencePage: async (_f, _n, i, _signal, cachedOnly) => { reads.push([i + 1, cachedOnly]); return pages(i + 1); } },
    store: {
      source: async () => ({ title: '매출', outline: [{ title: '비교', page: 1, key: '0', depth: 0 }] }),
      clips: async () => [{ page: 1, comment: '메모' }], comments: async () => [{ body: '의견' }],
      feedback: 'feedback' in options ? options.feedback : { guides: async () => guides, quizTrials: async () => trials },
      robo: { recent: async () => recent, excerpts: async () => [],
        save: async (_book, at, draft) => { saved.push({ page: at, ...draft }); return { id: '99', page: at, text: draft.text }; } },
    },
    request: async (_url, init) => {
      const payload = JSON.parse(init.body);
      for (const key of ['max_tokens', 'max_completion_tokens', 'max_output_tokens']) assert.ok(!(key in payload));
      assert.equal(payload.messages.length, 2);
      const [system, user] = payload.messages;
      const data = JSON.parse(user.content);
      assert.equal(system.role, 'system');
      assert.equal(user.role, 'user');
      calls.push({ system: system.content, data, body: init.body });
      assert.equal(calls.length, 1);
      const content = typeof reply === 'string' ? reply : JSON.stringify(reply);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
    },
  }, { folder: 'a', filename: 'sales.pdf' }, { page, language, ...options.input });
  return { calls, saved, result, reads };
}

test('the quiz level follows first answers and explicit reasons, one step per quiz', () => {
  assert.deepEqual(quizPlan([], []), { level: 1, form: 'case', retry: null });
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

test('unanswered quizzes change the form without scheduling the next quiz', () => {
  const plan = (...firsts) => quizPlan(firsts.map((first, i) => trial(i + 1, first)), []);
  assert.equal(plan(null).form, 'case');
  assert.equal(plan(null, null).form, 'spot');
  assert.equal(plan(null, 1, null).form, 'case');
  assert.equal(plan(null, null, null).form, 'spot');
  assert.equal(plan(null, null, null, null).form, 'predict');
  assert.equal(plan(null, null, null, null, null, null).form, 'case');
  assert.equal(plan(null, null, null, null).level, 1);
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
const parts = ['같은 달의 매출끼리 비교해요.', '계절에 따른 차이를 줄이기 위해서예요.'];
const core = { kind: 'core', source: 1, parts };

test('one request contains a complete numbered page, style preferences and recent reactions, with no private notes', async t => {
  for (const language of ['ko', 'en']) {
    const reply = language === 'ko' ? core : { ...core, parts: ['Compare sales in the same month.', 'This reduces seasonal variation.'] };
    const { calls, saved } = await generate(t, { language, reply, input: { depth: 3, length: 1 },
      recent: [idea(4)], trials: [trial(1, null)] });
    assert.equal(calls.length, 1);
    const { system, data } = calls[0];
    assert.equal(data.current.map(row => row.text).join(''), sales.trim());
    assert.ok(!system.includes(sales.trim()));
    assert.match(system, /advanced.*6 words/);
    assert.equal(data.recent[0].text, idea(4).text);
    assert.equal(data.responses[0].result, 'skipped');
    for (const key of ['guides', 'clips', 'comments', 'excerpts', 'chapters', 'section', 'book']) assert.ok(!(key in data));
    assert.deepEqual(saved, [{ page: 1, text: reply.parts.join(' '), meta: { lesson: 'core', clue: sales.trim() } }]);
  }
});

test('an opening requests only a core lesson and accepts two complete sentences in one field', async t => {
  const { calls, saved } = await generate(t, { reply: { ...core, parts: [parts.join(' ')] } });
  assert.equal(calls.length, 1);
  assert.match(calls[0].system, /"kind":"core"/);
  assert.doesNotMatch(calls[0].system, /"kind":"quiz"|concept|traps/);
  assert.equal(saved[0].text, parts.join(' '));
  assert.equal((await generate(t, { reply: { ...core, parts: [[...parts, '하나 더 써요.'].join(' ')] } })).result, null);
});

test('the current outline path excludes unrelated siblings, future sections and unvisited chapters', () => {
  const rows = [
    { depth: 0, page: null, title: '판매' }, { depth: 1, page: 1, title: '계획' },
    { depth: 1, page: 4, title: '비교' }, { depth: 2, page: 4, title: '계절성' },
    { depth: 0, page: 6, title: '배송' },
  ];
  assert.deepEqual(sectionPath(rows, 5), ['판매', '비교', '계절성']);
  assert.deepEqual(sectionPath(rows, 6), ['배송']);
  assert.deepEqual(sectionPath(null, 1), []);
});

test('context includes the full ordinary page and same-page evidence but keeps it out of system instructions', async t => {
  const text = sales.repeat(21).trim();
  assert.ok(text.length > 2600 && text.length < 6000);
  const recent = [{ ...idea(5, '매출'.repeat(80)), meta: { lesson: 'core', clue: '여름 매출' } },
    { ...idea(3), page: 2, meta: { clue: '이전 쪽의 근거' } }];
  const { calls, reads } = await generate(t, { pages: () => text, recent, reply: core });
  const { data, system } = calls[0];
  assert.deepEqual(reads, [[1, false]]);
  assert.equal(data.current.map(p => p.text).join(''), text);
  assert.deepEqual(data.sectionPath, ['비교']);
  assert.equal(data.recent[0].text, recent[0].text);
  assert.equal(data.recent[0].clue, '여름 매출');
  assert.ok(!('clue' in data.recent[1]));
  assert.match(system, /같은 대상/);
  assert.match(system, /Use sectionPath only/);
  assert.ok(!system.includes('여름 매출'));
  assert.equal(calls.length, 1);
});

test('one request focuses a long page on uncovered material within the input window', async t => {
  const covered = '같은 달의 매출끼리 비교하면 계절에 따른 차이를 줄일 수 있어요. ';
  const pages = () => covered.repeat(300) + '계약 기간에 따라 배송 비용이 달라져요.';
  const { calls } = await generate(t, { pages, recent: [{ ...idea(1), page: 1, text: covered }], reply: {} });
  assert.equal(calls.length, 1);
  const sent = calls[0].data.current.map(row => row.text).join('');
  assert.ok(sent.length > 2600 && sent.length <= 6000);
  assert.ok(pages().includes(sent));
  assert.match(sent, /배송 비용/);
});

test('a failed reader-card read is logged and generation goes on as before', async t => {
  const plain = await generate(t, { reply: core });
  const warn = t.mock.method(console, 'warn', () => {});
  for (const feedback of [
    { guides: async () => { throw new Error('relation "book_robo_guides" does not exist'); }, quizTrials: async () => [] },
    { guides: async () => [guide(1, 'book', 'all', 'reader')], quizTrials: () => { throw new TypeError('down'); } },
    undefined,
  ]) {
    const { calls, saved } = await generate(t, { feedback, reply: core });
    assert.deepEqual(calls, plain.calls);
    assert.equal(saved.length, 1);
  }
  assert.equal(warn.mock.callCount(), 3);
  assert.ok(warn.mock.calls.every(call => !/book_robo_guides/.test(call.arguments.join(' '))));
});

test('navigation pages skip the model and short pages stay on the current page', async t => {
  for (const text of ['목차', '', '12']) {
    const { calls, saved } = await generate(t, { pages: () => text, reply: core });
    assert.equal(calls.length, 0);
    assert.equal(saved.length, 0);
  }
  const text = '같은 달의 매출을 비교하면 계절의 영향을 줄일 수 있다.';
  const run = await generate(t, { pages: n => n === 1 ? text : sales, reply: core });
  assert.deepEqual(run.reads, [[1, false]]);
  assert.equal(run.saved[0].meta.clue, text);
});

test('a complete Korean explanation in declarative style still appears after one call', async t => {
  for (const lines of [['매출은 같은 달끼리 비교한다.', '계절에 따른 차이를 줄일 수 있다.'],
    ['매출은 같은 달끼리 비교합니다.', '계절에 따른 차이를 줄일 수 있습니다.']]) {
    const run = await generate(t, { reply: { ...core, parts: lines } });
    assert.equal(run.calls.length, 1);
    assert.equal(run.saved[0].text, lines.join(' '));
  }
});

test('malformed, unsupported, copied and incomplete replies stop with no second call or save', async t => {
  for (const reply of ['invalid', [], {}, null, { ...core, kind: 'unknown' }, { ...core, source: 9 }, { ...core, parts: [parts[0]] },
    { ...core, kind: 'concept', term: '계절' }, { ...core, kind: 'concept', term: '다른 달', parts: ['다른 달이에요.', parts[1]] },
    { ...core, kind: 'compare', parts: ['매출을 기준으로', parts[1]] }, { ...core, kind: 'condition', parts: ['영수증이 있으면', parts[1]] },
    { ...core, parts: ['word '.repeat(40) + '해요.', parts[1]] }, { ...core, parts: ['<tool_call>해요.', parts[1]] },
    { ...core, kind: 'quiz', alternative: 'core' }]) {
    const run = await generate(t, { reply });
    assert.equal(run.calls.length, 1);
    assert.equal(run.result, null);
    assert.deepEqual(run.saved, []);
  }
  assert.equal((await generate(t, { reply: core, recent: [idea(1, parts.join(' '))] })).result, null);
});

const cards = [
  guide(5, 'reader', 'all', 'robo'), guide(7, 'reader', 'line', 'reader'), guide(3, 'book', 'quiz', 'robo'),
  guide(12, 'book', 'line', 'robo', '본문에 예외 조건이 있으면 그 조건 때문에 결과가 뒤집히는 장면을 만들어'),
  guide(9, 'book', 'all', 'reader'), ...Array.from({ length: 9 }, (_, i) => guide(21 + i, 'reader', 'line', 'robo')),
];

test('guide credit is restricted to the chosen lesson and ordered by scope and author', async t => {
  const guides = [...cards, guide(42, 'book', 'concept', 'reader'), guide(43, 'reader', 'example', 'reader')];
  const { calls, saved } = await generate(t, { guides, recent: [idea(1)],
    reply: { ...core, kind: 'concept', term: '같은 달', used: ['c42', 'c9', 'c43', 'c3', 'c999'] } });
  assert.deepEqual(calls[0].data.guides.filter(item => item.must).map(item => item.id), ['c9', 'c42', 'c7', 'c43']);
  assert.deepEqual(saved[0].meta, { lesson: 'concept', clue: sales.trim(), used: ['42', '9'] });
});

test('all six lessons use one request and store complete sentences', async t => {
  for (const kind of ['core', 'concept', 'condition', 'compare', 'example', 'steps']) {
    const list = ['example','steps'].includes(kind) ? [kind === 'steps' ? parts[0] : '예를 들어 같은 달의 매출을 비교해요.', parts[1], '다른 달의 영향도 확인해요.'] : parts;
    const { saved } = await generate(t, { reply: { kind, source: 1, term: '같은 달', parts: list } });
    assert.equal(saved[0].meta.lesson, kind);
    assert.equal(saved[0].text, kind === 'steps' ? list.map((v,i) => (i+1)+'. '+v).join('\n') : list.join(' '));
  }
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

const quizReply = { kind: 'quiz', missed: ['다음 달에는 계절이 바뀔 수 있어.', '연간 매출에는 행사가 없던 달도 섞여.'], question: '행사 효과를 보려면 작년의 어느 기간과 매출을 비교할까?', clue: '같은 달', answer: '같은 달',
  traps: ['다음 달', '작년 전체'], explanation: sampleQuiz.explanation };
const quizFeedback = ['다음 달에는 계절이 바뀔 수 있어.', sampleQuiz.explanation, '연간 매출에는 행사가 없던 달도 섞여.'];

test('a first quiz and a guided quiz keep feedback in choice order without a reviewer', async t => {
  const first = await generate(t, { reply: quizReply });
  assert.equal(first.saved[0].quiz.correct, 0);
  assert.deepEqual(first.saved[0].quiz.feedback, [sampleQuiz.explanation, ...quizReply.missed]);
  const { calls, saved } = await generate(t, { recent: [idea(1)], guides: cards, reply: { ...quizReply, used: ['c9', 'c3', 'c7'] } });
  assert.match(calls[0].system, /recognise one condition/);
  assert.deepEqual(saved, [{ page: 1, text: quizReply.question, quiz: { ...sampleQuiz, feedback: quizFeedback },
    meta: { level: 1, form: 'case', clue: '같은 달', used: ['9', '3'], missed: [quizFeedback[0], null, quizFeedback[2]] } }]);
  for (const missed of [undefined, '계절', ['하나'], ['', '둘'], [1, 2], ['<tool_call>', '둘'], ['둘', '둘']]) {
    assert.equal((await generate(t, { reply: { ...quizReply, missed } })).result, null);
  }
  assert.match(quizPrompt({ level: 3, form: 'predict' }), /change a condition.*combine two conditions/);
});

test('a spot quiz asks for the misreading', async t => {
  const spot = { clue: '같은 달', question: '가게 규칙을 두고 세 사람이 한 말 중 본문을 잘못 이해한 건 뭘까?', answer: '행사 달이 달라도 매출만 보면 돼',
    traps: ['같은 달끼리 견줘야 계절 영향이 줄어', '영수증이 없으면 환불은 못 받아'], missed: ['같은 달 비교', '영수증 조건'],
    explanation: '달이 다르면 계절 차이가 매출에 섞여 버려.' };
  const { calls, saved } = await generate(t, { recent: [idea(10)], trials: [trial(3, null), trial(6, null)], reply: { kind: 'quiz', ...spot } });
  assert.match(calls[0].system, /Only answer is false/);
  assert.deepEqual(saved[0].meta, { level: 1, form: 'spot', clue: '같은 달', missed: ['같은 달 비교', null, '영수증 조건'] });
  assert.equal(saved[0].quiz.correct, 1);
});

const origin = '행사는 매년 같은 달에 열린다. 같은 달의 매출을 비교하면 계절의 영향을 줄일 수 있다. '.repeat(4);
const elsewhere = '배송은 주문한 다음 날 출발한다. 섬 지역은 배편이 있는 날에만 물건이 나간다. '.repeat(4);
const missedQuiz = trial(10, 0, { page: 2, text: quizReply.question });
const sinceMissed = [17, 16, 15, 14, 13, 12, 11].map(id => ({ ...idea(id), page: 5 }));
const again = { clue: '같은 달', question: '가게가 올해 행사를 7월로 옮겼다면 작년 어느 달 매출과 견줘야 할까?', answer: '작년 7월',
  traps: ['작년 6월', '작년 한 해 평균'], missed: ['행사 달이 같아야 해', '행사 없는 달이 섞여'], explanation: '행사 달이 같아야 계절 차이가 빠져.' };
const review = { page: 5, count: 6, recent: sinceMissed, trials: [missedQuiz], pages: n => n === 2 ? origin : elsewhere };

test('a missed question uses its cached passage while lessons remain grounded on the current page', async t => {
  const { calls, saved, reads } = await generate(t, { ...review, reply: { kind: 'quiz', ...again } });
  assert.deepEqual(reads, [[5, false], [2, true]]);
  assert.equal(calls[0].data.retry.question, quizReply.question);
  assert.equal(calls[0].data.retry.passage, origin.trim());
  assert.match(calls[0].data.current[0].text, /배송/);
  assert.deepEqual(saved, [{ page: 2, text: again.question, quiz: { choices: [...again.traps, again.answer], correct: 2,
    explanation: again.explanation, feedback: [...again.missed, again.explanation] },
    meta: { level: 1, form: 'case', clue: '같은 달', retryOf: '10', missed: [...again.missed, null] } }]);
  const lesson = await generate(t, { ...review, reply: { ...core, parts: ['주문 다음 날에 배송해요.', '섬은 배편이 있어야 해요.'] } });
  assert.equal(lesson.saved[0].page, 5);
  assert.match(lesson.saved[0].meta.clue, /배송/);
});

test('a repeated question or chosen trap cannot trigger another request', async t => {
  for (const copy of [{ ...again, question: quizReply.question }, { ...again, traps: ['다음 달', '작년 한 해 평균'] }]) {
    const run = await generate(t, { ...review, reply: { kind: 'quiz', ...copy } });
    assert.equal(run.calls.length, 1);
    assert.equal(run.result, null);
  }
  const evidence = { book: '매출', current: origin, excerpts: [], chapters: [], sparse: false, previous: [again.question] };
  assert.throws(() => quizDraft(again, 'ko', evidence, 17, { level: 1, form: 'case' }));
});

test('a missing or changed passage leaves the current page as the only source', async t => {
  for (const value of [null, '목차', elsewhere]) {
    const run = await generate(t, { ...review, pages: n => n === 2 ? value : sales, reply: quizReply });
    assert.ok(!run.calls[0].data.retry);
    assert.equal(run.saved[0].page, 5);
  }
  const beyond = await generate(t, { count: 1, recent: sinceMissed, trials: [missedQuiz], reply: quizReply });
  assert.deepEqual(beyond.reads, [[1, false]]);
});

test('a concept can recover a unique verbatim clue on the same page without another request', async t => {
  const pages = () => '계절마다 매출이 다르다. '.repeat(22) + '같은 달의 매출을 비교한다.';
  const reply = { ...core, kind: 'concept', term: '같은 달' };
  const run = await generate(t, { pages, reply });
  assert.equal(run.calls.length, 1);
  assert.match(run.saved[0].meta.clue, /같은 달/);
  const repeated = () => pages() + '같은 달의 매출을 비교한다. '.repeat(24);
  assert.equal((await generate(t, { pages: repeated, reply })).result, null);
});
