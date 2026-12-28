import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import {
  describeEvent, parseGuideOps, reflectionInput, reflectionPrompt, validateGuideOps,
} from '../dist/server/book-bot/robo/reflectionPrompt.js';
import { createRoboReflection } from '../dist/server/book-bot/robo/reflection.js';
import { createRoboRouter } from '../dist/server/book-bot/robo/router.js';

const bookA = { folder: 'Library', filename: 'a.pdf' };
const bookB = { folder: 'Library', filename: 'b.pdf' };
const event = (id, type, detail = {}, { book = bookA, fresh = true, message = Number(id) } = {}) => ({
  id: String(id), type, detail, at: '2026-12-25T00:00:00.000Z', book, title: book.filename.slice(0, -4), fresh,
  message: message === null ? null : { id: String(message), kind: 'bubble', text: 'Bubble ' + message, meta: {} },
});
const line = (id, extra = {}) => ({
  id: String(id), scope: 'book', when: 'line', do: 'Line ' + id, why: '', by: 'robo', used: 0, good: 0, bad: 0, book: bookA, events: [], ...extra,
});
const add = (events, extra = {}) => ({ op: 'add', when: 'line', do: '본문에 예외가 있으면 그 예외로 장면을 만들어', why: 'because', events, ...extra });

test('an add needs two bubbles or a reader note, a fresh event, and known ids', () => {
  const batch = {
    events: [
      event(1, 'rated', { value: 1, reasons: ['fresh'] }), event(2, 'revisited', {}, { message: 1 }),
      event(3, 'rated', { value: -1, reasons: ['tone'], note: '반말로 해 줘' }), event(4, 'commented'),
      event(5, 'rated', { value: 1, reasons: [] }, { fresh: false }), event(6, 'answered', { choice: 0, attempt: 1 }, { fresh: false }),
      event(7, 'seen', { ms: 10 }), event(8, 'seen', { ms: 10 }),
    ], guides: [], banned: [],
  };
  const check = (ops) => validateGuideOps(ops, batch);
  assert.deepEqual(check([add(['e1', 'e2'])]).dropped, { thin: 1 }, 'two reactions to one bubble are one observation');
  assert.deepEqual(check([add(['e1', 'e4'])]).changes, [{ op: 'add', scope: 'book', book: bookA, when: 'line',
    do: '본문에 예외가 있으면 그 예외로 장면을 만들어', why: 'because', events: ['1', '4'] }]);
  assert.equal(check([add(['e3'], { do: '반말로 말해' })]).changes.length, 1, 'one note is enough');
  assert.deepEqual(check([add(['e5', 'e6'])]).dropped, { stale: 1 });
  assert.deepEqual(check([add(['e7', 'e8'])]).dropped, { stale: 1 }, 'seen is never evidence');
  assert.deepEqual(check([add(['e1', 'e7'])]).dropped, { thin: 1 }, 'seen does not make a second bubble');
  assert.deepEqual(check([add(['e1', 'e99'])]).dropped, { unknown: 1 });
  assert.deepEqual(check([add(['e1', 4])]).dropped, { unknown: 1 });
  assert.deepEqual(check([add(['e1', 'e4'], { do: ' ' }), add(['e1', 'e4'], { do: 'x'.repeat(201) })]).dropped, { text: 2 });
  assert.deepEqual(check([add(['e1', 'e4'], { when: 'diagram' }), null, { op: 'merge' }]).dropped, { malformed: 3 });
  assert.deepEqual(check('nonsense'), { changes: [], dropped: {} });
  assert.deepEqual(check([add(['e1', 'e4']), add(['e1', 'e4'])]).dropped, { duplicate: 1 });
});

test('scope comes from the books of the evidence and a reader line never narrows', () => {
  const batch = {
    events: [event(1, 'commented'), event(2, 'commented', {}, { book: bookB }), event(3, 'asked', { text: 'why?' }, { message: null }),
      event(4, 'noted', { text: 'mine' }, { message: null, book: bookB })],
    guides: [line(10), line(11, { scope: 'reader', book: null, events: ['90'] }), line(12, { by: 'reader' })], banned: ['지운 줄.'],
  };
  const check = (ops) => validateGuideOps(ops, batch);
  assert.deepEqual(check([add(['e1', 'e2'])]).changes[0], { ...add(['1', '2']), scope: 'reader', book: null });
  assert.equal(check([add(['e1', 'e3'])]).changes[0].scope, 'book', 'a question counts as its own origin');
  assert.deepEqual(check([{ op: 'revise', id: 'c10', do: 'New', why: '', events: ['e4'] }]).changes,
    [{ op: 'revise', id: '10', scope: 'reader', book: null, do: 'New', why: '', events: ['4'] }], 'old book plus new book');
  assert.deepEqual(check([{ op: 'revise', id: 'c10', do: 'New', why: '', events: ['e1'] }]).changes[0],
    { op: 'revise', id: '10', scope: 'book', book: bookA, do: 'New', why: '', events: ['1'] });
  assert.deepEqual(check([{ op: 'revise', id: 'c11', do: 'New', why: '', events: ['e1'] }]).changes[0],
    { op: 'revise', id: '11', scope: 'reader', book: null, do: 'New', why: '', events: ['1', '90'] });
  assert.deepEqual(check([{ op: 'revise', id: 'c12', do: 'New', events: ['e1'] }, { op: 'remove', id: 'c12', events: ['e1'] }]).dropped, { reader: 2 });
  assert.deepEqual(check([{ op: 'remove', id: 'c10', why: 'bad', events: ['e1'] }, { op: 'revise', id: 'c10', do: 'x', events: ['e1'] }]),
    { changes: [{ op: 'remove', id: '10', why: 'bad', events: ['1'] }], dropped: { duplicate: 1 } });
  assert.deepEqual(check([{ op: 'remove', id: 'c77', events: ['e1'] }]).dropped, { unknown: 1 });
  assert.deepEqual(check([add(['e1', 'e3'], { do: '지운  줄' })]).dropped, { banned: 1 });
  assert.deepEqual(check([{ op: 'revise', id: 'c10', do: 'line 12.', events: ['e1'] }]).dropped, { duplicate: 1 });
});

test('adds stop at six lines per book and ten for the reader', () => {
  const events = [event(1, 'commented'), event(2, 'commented'), event(3, 'commented', {}, { book: bookB })];
  const book = { events, banned: [], guides: [1, 2, 3, 4, 5].map(id => line(id)) };
  const ops = [add(['e1', 'e2'], { do: 'first' }), add(['e1', 'e2'], { do: 'second' })];
  const result = validateGuideOps(ops, book);
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.dropped, { cap: 1 });
  assert.equal(validateGuideOps([{ op: 'remove', id: 'c1', events: ['e1'] }, ...ops], book).changes.length, 3, 'a removal frees a place');
  const reader = { events, banned: [], guides: [...Array(10).keys()].map(id => line(id + 1, { scope: 'reader', book: null })).concat(line(20)) };
  assert.deepEqual(validateGuideOps([add(['e1', 'e3'])], reader).dropped, { cap: 1 });
  assert.equal(validateGuideOps([{ op: 'revise', id: 'c20', do: 'wider', events: ['e3'] }], reader).changes[0].scope, 'book',
    'a full reader scope keeps the revision in its book');
});

test('events read as plain sentences and the prompt input carries prefixed ids', () => {
  const quiz = { choices: ['가', '나', '다'], correct: 1, explanation: 'x' };
  const asked = { ...event(1, 'answered', { choice: 2, attempt: 1 }), message: { id: '1', kind: 'bubble', text: '무엇일까?', quiz, meta: { missed: ['a', null, '조건 X'] } } };
  assert.deepEqual(describeEvent(asked, 'ko'), { id: 'e1', fresh: true, book: 'a',
    kind: 'quiz', used: [], robot: '퀴즈: 무엇일까? 보기: 1) 가 2) 나 3) 다 정답: 2번', reader: '퀴즈 1번째 시도에서 오답 "다"을 골랐다. 놓친 조건: 조건 X' });
  assert.equal(describeEvent({ ...asked, detail: { choice: 1, attempt: 2 } }, 'ko').reader, '퀴즈를 2번째 시도에 맞혔다.');
  assert.equal(describeEvent({ ...asked, type: 'seen', detail: { ms: 5 } }, 'ko').reader, '퀴즈를 풀지 않고 지나갔다.');
  assert.equal(describeEvent(event(2, 'rated', { value: -1, reasons: ['obvious', 'tone', 'bogus'], note: '짧게' }), 'ko').reader,
    '별로예요를 눌렀다. 이유: 뻔해, 말투가 별로. 메모: "짧게"');
  assert.equal(describeEvent(event(2, 'rated', { value: 1, reasons: ['fun'] }), 'en').reader, 'Pressed like. Reason: fun.');
  assert.equal(describeEvent(event(3, 'dismissed'), 'ko').reader, '이 말풍선을 지웠다.');
  assert.equal(describeEvent(event(3, 'commented'), 'ko').reader, '이 말풍선을 코멘트에 저장했다.');
  assert.deepEqual(describeEvent(event(4, 'asked', { text: '왜  그래?' }, { message: null }), 'ko'),
    { id: 'e4', fresh: true, book: 'a', reader: '이 책에 대해 봇에게 질문했다: "왜 그래?"' });
  assert.equal(describeEvent(event(5, 'drawn'), 'en').reader, 'Reaction: drawn');
  const input = reflectionInput({ events: [event(4, 'noted', { text: 'n' }, { message: null })], guides: [line(7, { used: 3, good: 2, bad: 1 })], banned: ['x'] }, 'ko');
  assert.deepEqual(input.cards, [{ id: 'c7', scope: 'book', when: 'line', do: 'Line 7', why: '', by: 'robo', result: { used: 3, good: 2, bad: 1 } }]);
  assert.equal(input.events[0].id, 'e4');
  assert.equal('language' in input, false);
  assert.equal(reflectionInput({ events: [], guides: [], banned: [] }, 'ja').language, 'ja');
  assert.match(reflectionPrompt('ko'), /^너는 책 읽는 친구 로봇의 관찰 노트를 관리해\./);
  assert.match(reflectionPrompt('ko'), /바꿀 것이 없으면 \{"ops":\[\]\}\. 억지로 만들지 마\.$/);
  assert.match(reflectionPrompt('ja'), /^You keep the observation notes/);
});

test('a model reply is read through fences and reasoning, and anything else is refused', () => {
  assert.deepEqual(parseGuideOps('```json\n{"ops":[]}\n```'), []);
  assert.deepEqual(parseGuideOps('<think>{maybe}</think>Here: {"ops":[{"op":"add"}]} done'), [{ op: 'add' }]);
  assert.equal(parseGuideOps('{"ops":"none"}'), null);
  assert.equal(parseGuideOps('I cannot'), null);
});

function fakeStore(overrides = {}) {
  const calls = { claim: [], apply: [], release: [], imported: [] };
  const state = { pending: 4, urgent: false, reflecting: false, batch: { claim: 'k', guides: [], banned: [],
    events: [event(1, 'commented'), event(2, 'commented')] } };
  const feedback = {
    status: async () => ({ pending: state.pending, urgent: state.urgent, reflecting: state.reflecting, reflectedAt: null, language: null }),
    claim: async (language) => { calls.claim.push(language); return state.batch; },
    apply: async (batch, changes) => { calls.apply.push(changes); state.pending = 0; return true; },
    release: async (claim) => { calls.release.push(claim); },
    importSignals: async (book, signals) => { calls.imported.push(signals); },
    guides: async () => [], quizTrials: async () => [], record: async () => 1,
    addGuide: async () => {}, updateGuide: async (id) => id === '1', removeGuide: async (id) => id === '1',
    ...overrides,
  };
  return { calls, state, store: { feedback, comments: async () => [], robo: { recent: async () => [] } } };
}
const reply = (content) => Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
const model = async () => ({ model: 'test', baseUrl: 'http://model.test/v1' });
const settle = async (check) => { for (let i = 0; i < 200 && !check(); i++) await delay(5); assert.ok(check()); };

test('the runner waits for four reactions or a note, sends no output limit and applies validated ops', async (t) => {
  t.mock.method(console, 'info', () => {});
  const { calls, state, store } = fakeStore();
  const bodies = [];
  const reflection = createRoboReflection({ store, resolveModel: model, request: async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return reply(JSON.stringify({ ops: [add(['e1', 'e2']), add(['e1'], { do: 'thin' })] }));
  } });
  state.pending = 3;
  reflection.notify(bookA, 'ko');
  await delay(30);
  assert.equal(bodies.length, 0, 'below the threshold nothing runs');
  state.urgent = true;
  reflection.notify(bookA, 'ko');
  await settle(() => calls.apply.length === 1);
  assert.deepEqual(calls.claim, ['ko']);
  assert.deepEqual(calls.apply[0].map(change => change.events), [['1', '2']]);
  assert.equal(calls.release.length, 0);
  assert.equal(bodies.length, 1);
  const { model: name, messages, stream, temperature, ...rest } = bodies[0];
  assert.deepEqual(rest, {}, 'no output limit or other parameter');
  assert.equal(messages[0].content, reflectionPrompt('ko'));
  assert.deepEqual(JSON.parse(messages[1].content).events.map(item => item.id), ['e1', 'e2']);
  assert.equal(console.info.mock.calls.length, 1);
  assert.doesNotMatch(console.info.mock.calls[0].arguments.join(' '), /Bubble/, 'the log line has counts only');
  assert.equal(reflection.active(), false);
});

test('an unreadable reply is corrected once, then the claim is released and the next run waits five minutes', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'info', () => {});
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { calls, state, store } = fakeStore();
  const replies = ['not json', '{"ops":[]}', 'bad', 'worse', '{"ops":[]}', '{"ops":[]}'];
  const bodies = [];
  const reflection = createRoboReflection({ store, resolveModel: model, request: async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return reply(replies.shift());
  } });
  reflection.notify(bookA, 'en');
  await settle(() => calls.apply.length === 1);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1].messages.slice(2).map(message => message.role), ['assistant', 'user']);
  assert.deepEqual(calls.apply[0], []);

  state.pending = 4;
  reflection.notify(bookA, 'en');
  await settle(() => calls.release.length === 1);
  assert.deepEqual(calls.release, ['k']);
  assert.equal(calls.apply.length, 1);
  await settle(() => !reflection.active());
  reflection.notify(bookA, 'en');
  await delay(30);
  assert.equal(bodies.length, 4, 'inside the backoff nothing is sent');
  await reflection.reflectNow(bookA, 'en');
  assert.equal(calls.apply.length, 2, 'the reader can still ask for a run');

  state.pending = 4;
  replies.unshift('bad', 'worse');
  reflection.notify(bookA, 'en');
  await settle(() => calls.release.length === 2);
  await settle(() => !reflection.active());
  t.mock.timers.tick(5 * 60_000);
  reflection.notify(bookA, 'en');
  await settle(() => calls.apply.length === 3);
});

test('a note that arrives during a run is reflected without another reaction', async (t) => {
  t.mock.method(console, 'info', () => {});
  const { calls, state, store } = fakeStore({ apply: async (_batch, changes) => {
    calls.apply.push(changes);
    // The first run did not read the note; the second one does.
    state.pending = state.urgent ? 1 : 0;
    if (calls.apply.length === 2) { state.pending = 0; state.urgent = false; }
    return true;
  } });
  const reflection = createRoboReflection({ store, resolveModel: model, request: async () => {
    if (!calls.apply.length) { state.urgent = true; reflection.notify(bookA, 'ko'); await delay(5); }
    return reply('{"ops":[]}');
  } });
  reflection.notify(bookA, 'ko');
  await settle(() => calls.apply.length === 2);
  await delay(30);
  assert.equal(calls.claim.length, 2, 'nothing is left, so it stops');
});

test('one run at a time, a held slot elsewhere is respected, and stop aborts the request', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { calls, state, store } = fakeStore();
  let signal;
  const reflection = createRoboReflection({ store, resolveModel: model, request: (_url, init) => new Promise((_, reject) => {
    signal = init.signal;
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  }) });
  state.reflecting = true;
  reflection.notify(bookA, 'ko');
  await reflection.reflectNow(bookA, 'ko');
  assert.equal(calls.claim.length, 0, 'another server holds the slot');
  state.reflecting = false;
  reflection.notify(bookA, 'ko');
  reflection.notify(bookA, 'ko');
  await settle(() => !!signal);
  assert.equal(reflection.active(), true);
  await reflection.reflectNow(bookA, 'ko');
  assert.equal(calls.claim.length, 1, 'a second trigger joins nothing and returns');
  reflection.stop();
  await settle(() => calls.release.length === 1);
  assert.equal(calls.apply.length, 0);
});

test('reader comments and Bot questions are imported once a minute, and a failing source only skips the import', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { calls, state, store } = fakeStore();
  state.pending = 0;
  store.comments = async () => [
    { id: 'c1', body: 'robot line', createdAt: '2026-12-01T00:00:00.000Z', source: 'robo' },
    { id: 'c2', body: 'bot wrote', createdAt: '2026-12-02T00:00:00.000Z' },
    { id: 'c3', body: 'x'.repeat(400), createdAt: '2026-12-03T00:00:00.000Z' },
  ];
  let fail = false;
  const reflection = createRoboReflection({ store, resolveModel: model, readerActivity: async (book, limit) => {
    if (fail) throw new Error('relation "pdfit_bot2_turns" does not exist');
    assert.equal(limit, 20);
    return { asked: [{ key: 'asked:t1', type: 'asked', text: 'why?', at: '2026-12-04T00:00:00.000Z' }], botComments: ['c2'] };
  } });
  reflection.notify(bookA, 'ko');
  await settle(() => calls.imported.length === 1);
  assert.deepEqual(calls.imported[0].map(signal => [signal.key, signal.type, signal.text.length]), [['noted:c3', 'noted', 300], ['asked:t1', 'asked', 4]]);
  reflection.notify(bookA, 'ko');
  await delay(20);
  assert.equal(calls.imported.length, 1, 'throttled per book');
  fail = true;
  await reflection.reflectNow(bookB, 'ko');
  assert.equal(calls.imported.length, 1, 'without the list of Bot comments nothing is imported');
});

async function serve(t, options) {
  const app = express().use(express.json()).use(createRoboRouter(options));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  return (method, path, body) => fetch(base + path + (path.includes('?') ? '' : '?folder=Library&filename=a.pdf'), {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('feedback routes validate input, answer 204/404/409/503 and return the card', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'info', () => {});
  const recorded = [];
  let modelReady = false;
  const { calls, state, store } = fakeStore({
    record: async (book, events) => { recorded.push(events); return events.length; },
    guides: async () => [{ id: '1', scope: 'book', when: 'line', do: 'Do', why: '', by: 'reader', used: 0, good: 0, bad: 0 }],
    addGuide: async (book, input) => { if (input.do === 'full') throw Object.assign(new Error('full'), { code: 'ROBO_GUIDE_LIMIT' }); },
  });
  state.pending = 2;
  const call = await serve(t, { store, resolveModel: async () => modelReady ? model() : null, request: async () => reply('{"ops":[]}') });
  const key = '00000000-0000-4000-8000-000000000001';

  assert.equal((await call('POST', '/robo/events', { language: 'ko', events: [{ key, messageId: '5', type: 'dismissed', detail: {} }] })).status, 204);
  assert.deepEqual(recorded, [[{ key, messageId: '5', type: 'dismissed', detail: {} }]]);
  assert.equal((await call('POST', '/robo/events', { language: 'ko', events: [] })).status, 400);
  assert.equal((await call('POST', '/robo/events?folder=Library&filename=a.pdf&driveFileId=d1', { language: 'ko', events: [{ key, messageId: '5', type: 'dismissed', detail: {} }] })).status, 400);
  assert.equal((await call('GET', '/robo/card?folder=Library&filename=a.pdf&driveFileId=d1')).status, 400);

  const card = await (await call('GET', '/robo/card')).json();
  assert.deepEqual(card, { guides: [{ id: '1', scope: 'book', when: 'line', do: 'Do', why: '', by: 'reader', used: 0, good: 0, bad: 0 }],
    quiz: { level: 1, form: 'case', retry: false }, pending: 2, reflecting: false, reflectedAt: null });
  assert.equal((await call('POST', '/robo/card', { do: 'New', when: 'quiz', scope: 'reader' })).status, 200);
  assert.equal((await call('POST', '/robo/card', { do: 'New', when: 'quiz' })).status, 400);
  assert.equal((await call('POST', '/robo/card', { do: 'full', when: 'all', scope: 'book' })).status, 409);
  assert.equal((await call('PATCH', '/robo/card/1', { do: 'Edited', when: 'all' })).status, 200);
  assert.equal((await call('PATCH', '/robo/card/2', { do: 'Edited', when: 'all' })).status, 404);
  assert.equal((await call('PATCH', '/robo/card/1', { do: '', when: 'all' })).status, 400);
  assert.equal((await call('PATCH', '/robo/card/x', { do: 'Edited', when: 'all' })).status, 400);
  assert.equal((await call('DELETE', '/robo/card/1')).status, 200);
  assert.equal((await call('DELETE', '/robo/card/2')).status, 404);

  assert.equal((await call('POST', '/robo/reflect', { language: 'ko' })).status, 503, 'no model');
  assert.equal((await call('POST', '/robo/reflect', {})).status, 400);
  modelReady = true;
  const after = await call('POST', '/robo/reflect', { language: 'ko' });
  assert.equal(after.status, 200);
  assert.equal((await after.json()).pending, 0, 'below the threshold the reader still gets a run');
  assert.equal(calls.apply.length, 1);
  await call('POST', '/robo/reflect', { language: 'ko' });
  assert.equal(calls.claim.length, 1, 'nothing pending starts nothing');
});

test('only reactions to the relevant lesson can teach, revise or remove its instructions', () => {
  const example = event(1, 'rated', { value: -1, note: '계산 과정을 보여 줘' });
  example.message.meta = { lesson: 'example', used: ['7'] };
  const other = event(2, 'commented');
  other.message.meta = { lesson: 'concept' };
  const batch = { events: [example, other], guides: [line(7, { when: 'example' }), line(8, { when: 'concept' })], banned: [] };
  const input = reflectionInput(batch, 'ko');
  assert.equal(input.events[0].kind, 'example');
  assert.deepEqual(input.events[0].used, ['c7']);
  assert.equal(describeEvent(event(3, 'commented'), 'ko').kind, 'line');
  const run = op => validateGuideOps([op], batch);
  for (const when of ['all', 'line', 'example']) assert.equal(run(add(['e1'], { when })).changes[0].when, 'example');
  for (const when of ['concept', 'quiz']) assert.deepEqual(run(add(['e1'], { when })).dropped, { target: 1 });
  for (const op of ['remove', 'revise']) {
    assert.deepEqual(run({ op, id: 'c8', do: 'New', events: ['e1'] }).dropped, { target: 1 });
    assert.equal(run({ op, id: 'c7', do: 'New', events: ['e1'] }).changes.length, 1);
  }
  assert.equal(run(add(['e1', 'e2'])).changes[0].when, 'line');
  assert.deepEqual(run(add(['e1', 'e2'], { when: 'all' })).dropped, { target: 1 });
});
