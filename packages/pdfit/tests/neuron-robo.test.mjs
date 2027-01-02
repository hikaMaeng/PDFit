import test from 'node:test';
import { EventEmitter } from 'node:events';
import { registerRobo } from '../dist/server/book-bot/robo/router.js';
import { AiModelQueue } from '../dist/server/services/aiModelQueue.js';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { getRobo, RoboModel, runAssistantRoboAction } from '../dist/front/components/book-bot/robo/model.js';
import { pose, tricks } from '../dist/front/components/book-bot/robo/pose.js';
import { Antennae } from '../dist/front/components/book-bot/robo/antennae.js';
import { generateRoboIdea, sparsePage } from '../dist/server/book-bot/robo/idea.js';
import { rankIdeas, oneIdea, readingFocus } from '../dist/server/book-bot/robo/voice.js';
import { parseRoboHistory, parseRoboInput } from '../dist/common/protocol/book-bot/robo.js';

const message = (n) => ({ id: String(n), text: 'Idea ' + n, page: n });
// Server fakes: generation reads bubbles with their meta and an empty reader card.
const roboTurn = (n) => ({ ...message(n), meta: {}, dismissed: false });
const noCard = { guides: async () => [], quizTrials: async () => [] };

test('the workspace remembers an exhausted page, not a cancellation or a deliberate retry', async () => {
  let source = '겨울눈에는 다음 봄에 펼칠 잎이 있어요.';
  const calls = [];
  const failed = new Set();
  const options = {
    resolveModel: async () => ({ model: 'test', baseUrl: 'http://example.test/v1' }),
    ocr: { pdfPageCount: async () => 1, readReferencePage: async () => source },
    store: { source: async () => ({ title: '숲' }), feedback: noCard, robo: { recent: async () => [] } },
    request: async (_url, init) => {
      calls.push({ headers: init.headers, messages: JSON.parse(init.body).messages });
      const content = calls.length === 1 ? '{"kind":"concept"}' : calls.length <= 3 ? '{"source":1}' : '{}';
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] },
        { headers: { 'x-apibond-session-id': 'test-relay' } });
    },
  };
  const run = (manual = false, signal) => generateRoboIdea(options, { folder: 'a', filename: 'trees.pdf' },
    { page: 1, language: 'ko' }, signal, { failed, manual });
  await assert.rejects(run(false, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(failed.size, 0);
  assert.equal(await run(), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers['x-apibond-session-id'], undefined);
  assert.ok(!calls[0].messages[0].content.includes(source));
  for (let i = 0; i < 100; i++) assert.equal(await run(), null);
  assert.equal(calls.length, 1);
  await run(true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].headers['x-apibond-session-id'], undefined);
  source += ' 원문이 바뀌었어요.';
  await run();
  assert.equal(calls.length, 3);
});

test('a transport failure waits for an explicit retry and a new page never inherits a backoff', async t => {
  const { model, posts, tick } = await reader(t);
  posts[0].finish(null);
  await tick(0);
  await tick(900_000);
  assert.equal(posts.length, 1);
  model.retryPage();
  posts[1].finish(null);
  await tick(0);
  model.follow(3, 'ko');
  await tick(750);
  assert.equal(posts[2].page, 3);
  model.setVisible(false);
});

test('the three stalks bend independently, remain attached and trail a head turn', () => {
  const rig = new Antennae();
  const still = new Antennae();
  const gaps = new Set();
  for (let i = 0; i < 600; i++) {
    const action = i < 300 ? 'idle' : 'talk';
    const a = rig.advance(1/30, action, i < 60 ? 0 : 12, false);
    const b = still.advance(1/30, action, 0, false);
    if (i === 60) assert.ok(a[1].x < b[1].x);
    if (i === 180) assert.ok(Math.abs(a[1].x - b[1].x) < .001);
    for (const [j, tip] of a.entries()) {
      assert.ok(tip.path.startsWith('M' + (45 + j * 20) + ' 38'));
      const [x,y] = tip.path.split(' L').at(-1).split(' ').map(Number);
      assert.ok(Math.abs(Math.hypot(tip.x-x, tip.y-y)-8) < .001);
    }
    gaps.add(Math.round(a[2].x-a[1].x));
  }
  assert.ok(gaps.size > 10);
});
test('all ten gestures have distinct poses and both motion settings animate idle and speech', () => {
  assert.equal(tricks.length, 10);
  for (const reduced of [false, true]) {
    const sample = name => Array.from({ length: 24 }, (_, i) => pose(i / 8, name, i / 24, reduced));
    const idle = sample('idle');
    const talk = sample('talk');
    assert.equal(new Set(tricks.map(t => JSON.stringify(sample(t)))).size, 10);
    for (const key of ['lift', 'tilt', 'left', 'right', 'nod']) {
      assert.ok(new Set(idle.map(p => p[key])).size > 10);
    }
    assert.ok(talk.some(p => p.open > .8) && talk.some(p => p.open === 0));
    assert.ok(idle.every(p => p.open === 0));
    assert.ok(sample('nap').some(p => p.sleep && !p.eyeR));
    assert.ok(sample('hearts').some(p => p.hearts));
  }
});
async function reader(t, initial = [], more = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  t.mock.method(performance, 'now', () => Date.now());
  const posts = [];
  const model = new RoboModel('/robo?folder=test', async (url, init) => {
    if (url.startsWith('/robo/events')) return new Response(null, { status: 204 });
    if (!init.body) return Response.json(url.includes('&before=') ? { messages: [message(1)], more: false } : { messages: initial.map(m => ({ lesson: 'core', ...m, page: 2 })), more });
    return new Promise(resolve => posts.push({ ...JSON.parse(init.body), signal: init.signal, finish: n => resolve(n ? Response.json(message(n)) : new Response(null, {status: 503})) }));
  });
  model.follow(2, 'ko');
  model.setVisible(true);
  await flush();
  return { model, posts, tick: async ms => { t.mock.timers.tick(ms); await flush(); } };
}

test('a folded book opens silently and rapid reader and assistant toggles save in order', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', (url, init) => new Promise(resolve => calls.push({ url, init, resolve })));
  const model = getRobo({ folder: 'A/B', filename: 'x y.pdf' }, true);
  model.follow(3, 'ko');
  model.setVisible(true);
  model.follow(4, 'ko');
  assert.equal(model.minimized, true);
  assert.equal(calls.length, 0);
  model.setVisible(false);
  model.setMinimized(false);
  model.setMinimized(false);
  await runAssistantRoboAction(model, { operation: 'minimize' });
  assert.equal(calls.length, 1);
  calls[0].resolve(Response.json({ ok: true }));
  await flush();
  assert.deepEqual(calls.map(({ init }) => JSON.parse(init.body)), [{ minimized: false }, { minimized: true }]);
  for (const { url, init, resolve } of calls) {
    assert.equal(url, '/api/viewer-state/A%2FB/x%20y.pdf/robo');
    assert.equal(init.method, 'PUT');
    assert.equal(init.keepalive, true);
    resolve(Response.json({ ok: true }));
  }
  await flush();
});

test('a page change rejects late data and clears only unseen prefetch; preferences never specify a category', async t => {
  const { model, posts, tick } = await reader(t);
  model.follow(3, 'ko');
  model.follow(7, 'ja');
  assert.equal(posts[0].signal.aborted, true);
  posts[0].finish(2);
  await flush();
  assert.equal(model.current, undefined);
  await tick(749);
  assert.equal(posts.length, 1);
  await tick(1);
  assert.equal(posts[1].page, 7);
  assert.equal(posts[1].language, 'ja');
  posts[1].finish(7);
  await flush();
  await tick(59_999);
  assert.equal(posts.length, 2);
  await tick(1);
  posts[2].finish(8);
  await flush();
  model.configure('length', 1);
  await tick(60_001);
  assert.equal(model.current.page, 7);
  assert.equal(posts[3].length, 1);
  model.configure('depth', 3);
  posts[3].finish(9);
  await flush();
  assert.equal(posts[4].depth, 3);
  assert.ok(posts.every(post => !('request' in post || 'disabled' in post)));
  posts[4].finish(10);
  await flush();
  await tick(60_001);
  assert.equal(model.current.page, 10);
  await model.move(-1);
  assert.equal(model.current.page, 7);
});

test('turning pages retains the displayed explanation until a fresh response replaces it', async t => {
  const { model, posts, tick } = await reader(t, [message(1)]);
  const first = model.current;
  const updates = [];
  model.subscribe(() => updates.push([model.current?.id, model.generating]));
  model.follow(3, 'ko');
  assert.equal(model.current, first);
  assert.equal(model.previous, false);
  assert.equal(model.generating, false);
  assert.ok(posts[0].signal.aborted);
  posts[0].finish(2);
  await flush();
  assert.equal(model.current, first);
  await tick(750);
  assert.deepEqual(updates.at(-1), ['1', true]);
  posts[1].finish(3);
  await flush();
  assert.equal(model.current.id, '3');
  assert.ok(updates.every(([id]) => id === '1' || id === '3'));
  assert.equal(posts.length, 2);
  assert.deepEqual(updates.at(-1), ['3', false]);
  await model.move(-1);
  assert.equal(model.current.id, '1');
});

test('a saved explanation on another page bypasses the first-message hint even during history lookup', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const model = new RoboModel('/robo', async (_url, init) => init.body
    ? Response.json({ redraft: true, idle: true })
    : Response.json({ messages: [{ ...message(5), lesson: 'core' }], more: false }));
  const hints = [];
  model.subscribe(() => hints.push(model.waitingForFirstMessage));
  model.follow(9, 'ko');
  model.setVisible(true);
  assert.equal(model.waitingForFirstMessage, false);
  await flush();
  assert.equal(model.current.page, 5);
  assert.equal(model.generating, false);
  assert.equal(hints.includes(true), false);
});

test('dismissing the only message never restarts the first-message hint', async t => {
  const { model, posts, tick } = await reader(t);
  assert.equal(model.waitingForFirstMessage, true);
  assert.equal(model.generating, true);
  posts[0].finish(2);
  await flush();
  model.dismiss();
  await tick(10_001);
  assert.equal(model.current, undefined);
  assert.equal(model.waitingForFirstMessage, false);
  assert.equal(model.generating, true);
});

test('retrying an empty bubble asks once and clears the waiting state without choosing a kind', async t => {
  const { model, posts } = await reader(t);
  assert.equal(model.waitingToRetry, false);
  posts[0].finish(null);
  await flush();
  assert.equal(model.waitingToRetry, true);
  model.retryPage();
  model.retryPage();
  assert.equal(model.waitingToRetry, false);
  assert.equal(posts.length, 2);
  assert.equal(posts[1].request, undefined);
  posts[1].finish(2);
  await flush();
  assert.equal(model.current.page, 2);
});

test('only successful navigation resets exposure and queued messages stay private until shown', async t => {
  const { model, posts, tick } = await reader(t, [message(1), message(2)]);
  posts[0].finish(3);
  await tick(50_000);
  await model.move(-1);
  assert.equal(model.next, true);
  await tick(35_000);
  await model.move(1);
  assert.equal(model.next, false);
  await tick(59_999);
  assert.equal(model.current.id, '2');
  await tick(1);
  assert.equal(model.current.id, '3');
});

test('minimizing aborts the draft, pauses the queue and resumes on the latest page', async t => {
  const { model, posts, tick } = await reader(t, [message(1)]);
  await tick(10_000);
  model.setMinimized(true);
  assert.equal(model.minimized, true);
  assert.equal(posts[0].signal.aborted, true);
  posts[0].finish(3); // A late response from a transport that ignored cancellation.
  model.follow(8, 'ja');
  model.setVisible(false);
  model.setVisible(true);
  await tick(600_000);
  assert.equal(posts.length, 1);
  assert.equal(model.current.id, '1');
  model.setMinimized(false);
  assert.equal(posts[1].page, 8);
  assert.equal(posts[1].language, 'ja');
  posts[1].finish(2);
  await tick(49_999);
  assert.equal(model.current.id, '1');
  await tick(1);
  assert.equal(model.current.id, '2');
  assert.equal(posts.length, 2);
  await tick(60_000);
  assert.equal(posts.length, 3);
  assert.equal(model.current.id, '2');
});

test('an interrupted event stream resumes immediately without the offline retry delay', async () => {
  let cancelled = 0;
  const pages = [];
  const model = new RoboModel('/robo', async (_url, init) => {
    if (!init.body) return Response.json({ messages: [], more: false });
    pages.push(JSON.parse(init.body).page);
    return new Response(new ReadableStream({ cancel() { cancelled++; } }), {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  model.setMinimized(true);
  model.follow(1, 'ko');
  model.setVisible(true);
  await flush();
  assert.deepEqual(pages, []);
  model.setMinimized(false);
  await flush();
  model.setMinimized(true);
  model.follow(3, 'ko');
  model.setMinimized(false);
  await flush();
  assert.equal(cancelled, 1);
  assert.deepEqual(pages, [1, 3]);
  model.setMinimized(true);
  await flush();
  assert.equal(cancelled, 2);
});

test('a minimized robot cannot wake up on an offline retry', async t => {
  const { model, posts, tick } = await reader(t);
  posts[0].finish(null);
  await flush();
  model.setMinimized(true);
  await tick(300_001);
  assert.equal(posts.length, 1);
  model.setMinimized(false);
  assert.equal(posts.length, 1);
});

test('blur withdraws an unstarted request and resets the next display interval', async t => {
  const { model, posts, tick } = await reader(t, [message(1)]);
  await tick(10_000);
  model.setVisible(false);
  assert.equal(posts[0].signal.aborted, true);
  posts[0].finish(2);
  await tick(120_000);
  assert.equal(posts.length, 1);
  assert.equal(model.current.id, '1');
  model.setVisible(true);
  await tick(59_999);
  assert.equal(posts.length, 1);
  await tick(1);
  assert.equal(posts.length, 2);
  model.setVisible(false);
});

test('an acknowledged stream finishes across blur and the next request waits a fresh minute', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  t.mock.method(performance, 'now', () => Date.now());
  const posts = [];
  const model = new RoboModel('/robo', async (_url, init) => {
    if (!init.body) return Response.json({ messages: [], more: false });
    if (_url.includes('/events')) return new Response(null, { status: 204 });
    assert.equal(init.headers['X-PDFit-Robo-Progress'], '1');
    return new Response(new ReadableStream({ start(stream) { posts.push({ signal: init.signal, stream }); } }),
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  model.follow(2, 'ko');
  await flush();
  assert.equal(posts.length, 0);
  model.setVisible(true);
  await flush();
  const { stream, signal } = posts[0];
  const send = value => stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(value) + '\n\n'));
  send({ running: true });
  await flush();
  model.setVisible(false);
  assert.equal(signal.aborted, false);
  send(message(2));
  await flush();
  assert.equal(model.current.id, '2');
  t.mock.timers.tick(150_000);
  assert.equal(posts.length, 1);
  model.setVisible(true);
  t.mock.timers.tick(59_999);
  assert.equal(posts.length, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(posts.length, 2);
  model.setVisible(false);
  assert.ok(posts[1].signal.aborted);
  await flush();
});

test('losing focus during a page turn prevents the pending timer from sending a request', async t => {
  const { model, posts, tick } = await reader(t);
  model.follow(3, 'ko');
  posts[0].finish(2);
  await tick(400);
  model.setVisible(false);
  await tick(60_000);
  assert.equal(posts.length, 1);
  model.follow(4, 'ko');
  await tick(60_000);
  assert.equal(posts.length, 1);
  model.setVisible(true);
  assert.equal(posts[1].page, 4);
  model.setVisible(false);
});

test('Robo announces a model response only after upstream admission, including to late readers', async () => {
  let handler, release;
  const upstream = Promise.withResolvers();
  const queue = new AiModelQueue(1);
  const gate = queue.run({}, () => new Promise(resolve => { release = resolve; }));
  let calls = 0;
  registerRobo({ get() {}, post(_path, fn) { handler = fn; } }, {
    resolveModel: async () => ({ model: 'test', baseUrl: 'http://example.test/v1', requestQueue: queue }),
    ocr: { pdfPageCount: async () => 2, readReferencePage: async () => '가지의 겨울눈' },
    store: { source: async () => ({ title: '숲' }), feedback: noCard, robo: { recent: async () => [] } },
    request: async () => { calls++; return upstream.promise; },
  });
  const open = (progress = true) => {
    const res = new EventEmitter(), frames = [];
    Object.assign(res, { set() {}, flushHeaders() {}, write(frame) { frames.push(JSON.parse(frame.slice(6))); }, end() {} });
    const done = handler({ query: { folder: 'a', filename: 'trees.pdf' }, body: { page: 1, language: 'ko' },
      get: key => progress && key === 'X-PDFit-Robo-Progress' ? '1' : undefined, accepts: () => 'text/event-stream' }, res);
    return { frames, done, close: () => res.emit('close') };
  };
  const cancelled = open();
  await flush();
  assert.equal(queue.waiting, 1);
  cancelled.close();
  await cancelled.done;
  assert.equal(queue.waiting, 0);
  assert.equal(calls, 0);
  const a = open(), legacy = open(false);
  release();
  await gate;
  await flush();
  assert.equal(calls, 1);
  assert.deepEqual(a.frames, []);
  let stream;
  upstream.resolve(new Response(new ReadableStream({ start(c) { stream = c; } }), { headers: { 'Content-Type': 'text/event-stream' } }));
  await flush();
  const b = open();
  assert.deepEqual(a.frames, [{ running: true }]);
  assert.deepEqual(b.frames, a.frames);
  assert.deepEqual(legacy.frames, []);
  stream.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"{}"}}]}\n\ndata: [DONE]\n\n'));
  await Promise.all([a.done, b.done, legacy.done]);
  assert.equal(calls, 1);
  assert.deepEqual(legacy.frames, [{ redraft: true, idle: true }]);
  assert.deepEqual(a.frames, [{ running: true }, ...legacy.frames]);
  assert.deepEqual(b.frames, a.frames);
});

test('offline replay and paginated history do not delay the next page', async t => {
  const { model, posts, tick } = await reader(t, [message(2)], true);
  assert.equal(model.current.id, '2');
  posts[0].finish(null);
  await flush();
  await model.move(-1);
  assert.equal(model.current.id, '1');
  assert.equal(model.previous, false);
  model.follow(12, 'ko');
  await tick(750);
  assert.equal(posts[1].page, 12);
  posts[1].finish(12);
  await flush();
  await tick(60_001);
  await tick(60_001);
  assert.equal(model.current.id, '12');
});

test('contents and references never sample another page, even when a quiz is due', async () => {
  for (const pageText of ['목차\n' + 'Chapter '.repeat(30), 'References', '', '123']) {
    const result = await generateRoboIdea({
      resolveModel: async () => ({ model: 'test', baseUrl: 'http://example.test/v1' }),
      ocr: { pdfPageCount: async () => 10, readReferencePage: async (_f,_n,i) => { assert.equal(i, 1); return pageText; } },
      store: { source: async () => ({ title: 'Test' }), feedback: noCard, robo: { recent: async () => [roboTurn(1)] } },
      request: async () => assert.fail('no draft'),
    }, { folder: 'a', filename: 'test.pdf' }, { page: 2, language: 'ko' });
    assert.equal(result, null);
  }
});

test('contracts reject malformed items and tool text, preserving decimal points and CJK punctuation', () => {
  assert.equal(oneIdea('3.14를 대입해 볼까요? 두 번째.', 'ko'), '3.14를 대입해 볼까요?');
  assert.equal(oneIdea('どう思う？次です。', 'ja'), 'どう思う？');
  assert.throws(() => oneIdea('<tool_call>oops', 'en'));
  assert.equal(parseRoboInput({ page: 0, language: 'ko' }), null);
  assert.equal(parseRoboHistory({ more: false, messages: [message(2), message(1)] }), null);
});

test('a grounded fresh observation wins over a missing clue, a near-repeat or another quiz', () => {
  const evidence = { book: '숲', current: '나무는 겨울에 잎을 떨구고 싹을 준비해.', excerpts: [], chapters: [],
    sparse: false, previous: ['잎이 떨어진 뒤엔 어떤 모습일까?'] };
  const notice = { clue: '싹을 준비', line: '겨울 나뭇가지를 확대하면 봄이 벌써 짐을 싸 둔 셈이네.' };
  const play = { clue: '잎을', line: '잎이 떨어진 뒤엔 어떤 모습일까, 궁금하지?' };
  const attempt = { clue: '다람쥐', line: '다람쥐도 여기서 잠을 자겠네.' };
  assert.deepEqual(rankIdeas(JSON.stringify({ notice, play, try: attempt }), 'ko', evidence, 1),
    [{ line: notice.line, voice: 'notice', clue: notice.clue, used: [] }]);
  assert.throws(() => rankIdeas(JSON.stringify({ play, try: attempt }), 'ko', evidence, 2));
  const quiz = { clue: '겨울', line: '겨울에 나뭇가지가 어떤 색일까?' };
  assert.equal(rankIdeas(JSON.stringify({ notice, try: quiz }), 'ko', evidence, 2)[0].line, notice.line);
});

test('Korean drafts drop stray fragments and unsupported clause numbers while keeping source terms', () => {
  const evidence = { book: '규칙', current: '서비스 약관 제3조, API와 pdf 파일', excerpts: [], chapters: [],
    sparse: false, previous: [] };
  const rank = line => rankIdeas(JSON.stringify({ notice: { clue: '약관', line } }), 'ko', evidence, 0);
  assert.throws(() => rank('어느 쪽인지orc를 따라가면 보이네.'));
  assert.throws(() => rank('약관 4조가 없어지면 그때는 어떨까?'));
  const valid = '제3조에서 말한pdf를 API로 볼 수 있을까?';
  assert.deepEqual(rank(valid + '.').map(item => item.line), [valid]);
});

test('Korean observations keep conversational endings when comparing a row', () => {
  const evidence = { book: '그래프', current: '스키마 정의 방식. RDF는 온톨로지, 속성 그래프는 레이블과 속성을 쓴다.',
    sparse: false, excerpts: [], chapters: [], previous: [] };
  const rank = line => rankIdeas(JSON.stringify({ notice: { clue: '스키마 정의 방식', line } }), 'ko', evidence, 0, 'idea');
  assert.throws(() => rank('속성 그래프는 레이블과 속성으로 더 직관적으로 잡는다.'));
  assert.equal(rank('구조를 정의할 때 RDF는 온톨로지를, 속성 그래프는 레이블과 속성을 써.').length, 1);
});

test('a clue must come from the current passage and Korean lines cannot add frequency or stray words', () => {
  const evidence = { book: '업무', current: '회의 녹음 전에 동의를 확인한다. PDF 파일과 Teams 설정', sparse: false,
    excerpts: [{ text: '첨부 파일 관리' }], chapters: [], previous: [] };
  const rank = (line, clue = '회의 녹음') => rankIdeas(JSON.stringify({ notice: { line, clue } }), 'ko', evidence, 0);
  for (const line of ['2장 얘기랑 1절 마지막이 같은 구조네.', '22쪽의 그 대목을 다시 읽어봐.', '이건 참고 메모가 아니다.', '빈 칸이 드러나不漏을 찾을 수 있잖아.',
    '어디가 막혔는지 뒤늦게找不到해.', '회의를 かな로 녹음해.', '직원 계정에서 새는 걸 발견하면 bans만 세우게 돼.', '지운 파일이 우표Stamped인 줄 아는 거지.', '동의가 뒤늦게 따라오는 건 꽤 흔한 일이야.']) {
    assert.throws(() => rank(line));
  }
  assert.throws(() => rank('파일을 붙여 보면 차이를 알 수 있어.', '첨부 파일'));
  assert.throws(() => rankIdeas('근거가 없어도 한마디 할게.', 'ko', evidence, 0));
  assert.equal(rank('Teams에서 녹음을 켜기 전에 동의 문구부터 띄워 볼래.').length, 1);
});

test('an open question leaves room for the reader to decide', () => {
  const evidence = { book: '앨범', current: '사진의 날짜와 보관 기준', sparse: false,
    excerpts: [], chapters: [], previous: [] };
  const ask = line => rankIdeas(JSON.stringify({ notice: { clue: '사진', line } }), 'ko', evidence, 1, 'question');
  assert.throws(() => ask('날짜가 있으면 구분이 되잖아?'));
  assert.throws(() => ask('날짜를 같이 적어 두면 찾기 쉽겠네.'));
  assert.equal(ask('필름을 산 날과 사진을 찍은 날 중 앨범에는 뭘 적어 둘까?').length, 1);
});

test('Robo revisits neglected details and can focus beyond the first OCR window', () => {
  const a = '비가 오는 날마다 정류장에서 가방에 넣어 둔 보라색 우산을 꺼냈다. '.repeat(3);
  const b = '다음 기차가 떠난 뒤에도 안내판에는 두 사람 이름이 나란히 남아 있었다. '.repeat(3);
  const first = readingFocus(a+b, 'ko', [], 0);
  assert.match(first.focus, /우산/);
  const later = readingFocus(a.repeat(35)+b, 'ko', ['정류장에서 가방에 넣어 둔 보라색 우산을 꺼냈네.'], 1);
  assert.match(later.focus, /기차/);
  assert.ok(later.current.includes(later.focus));
  assert.ok(later.current.length <= 2600);
});

test('even legacy redraft responses stop after one request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  t.mock.method(performance, 'now', () => Date.now());
  let calls = 0;
  const model = new RoboModel('/robo?folder=test', async (_url, init) => {
    if (!init.body) return Response.json({ messages: [{ ...message(1), lesson: 'core' }], more: false });
    calls++;
    return Response.json({ redraft: true });
  });
  model.follow(1, 'ko');
  model.setVisible(true);
  await flush();
  t.mock.timers.tick(900_000);
  await flush();
  assert.equal(calls, 1);
  assert.equal(model.current.id, '1');
  model.setVisible(false);
});

function assertKoreanBias(payload) {
  assert.equal(Object.keys(payload.logit_bias ?? {}).length, 58_913);
  assert.ok(Object.values(payload.logit_bias).every(value => value === -80));
}

test('Qwen produces a complete lesson in one call and never retries a lost connection', async () => {
  const replies = [JSON.stringify({ kind: 'core', source: 1, parts: ['겨울눈 속에 다음 계절이 이미 들어 있어요.', '봄에 펼칠 잎이 있어요.'] })];
  const saved = [];
  let calls = 0;
  const options = {
    resolveModel: async () => ({ model: 'qwen4-35b', baseUrl: 'http://example.test/v1' }),
    ocr: { pdfPageCount: async () => 1, readReferencePage: async () => '가지의 겨울눈' },
    store: {
      source: async () => ({ title: '숲' }), clips: async () => [], comments: async () => [],
      feedback: noCard,
      robo: { recent: async () => [], excerpts: async () => [], save: async (_, page, draft) => saved.push(draft.text) },
    },
    request: async (_url, init) => {
      const payload = JSON.parse(init.body);
      assert.equal(payload.messages.length, 2);
      assert.equal(payload.reasoning_effort, 'none');
      assertKoreanBias(payload);
      calls++;
      if (!replies.length) throw new Error('disconnected');
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: replies.shift() } }] });
    },
  };
  const run = () => generateRoboIdea(options, { folder: 'a', filename: 'trees.pdf' }, { page: 1, language: 'ko' });
  await run();
  assert.deepEqual(saved, ['겨울눈 속에 다음 계절이 이미 들어 있어요. 봄에 펼칠 잎이 있어요.']);
  assert.equal(calls, 1);
  await assert.rejects(run);
  assert.equal(calls, 2);
});


const sampleQuiz = { choices: ['다음 달', '같은 달', '작년 전체'], correct: 1, explanation: '행사가 같은 달이어야 행사 효과를 구별할 수 있어.' };
test('quiz choices reset on replay, repeated attempts and reopening, while answers extend reading time', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  t.mock.method(performance, 'now', () => Date.now());
  const history = [message(1), { ...message(2), quiz: sampleQuiz }];
  const make = async () => {
    let calls = 0;
    const model = new RoboModel('/robo?folder=test', async (_url, init) => {
      if (!init.body) return Response.json({ messages: history, more: false });
      return ++calls === 1 ? Response.json(message(3)) : new Promise(() => {});
    });
    model.follow(2, 'ko');
    model.setVisible(true);
    await flush();
    return model;
  };
  const model = await make();
  assert.deepEqual(model.current.quiz, sampleQuiz);
  model.answer(9);
  assert.equal(model.selection, undefined);
  model.answer(0);
  model.answer(1);
  assert.equal(model.selection, 0);
  model.tryAgain();
  model.answer(1);
  assert.equal(model.selection, model.current.quiz.correct);
  await model.move(-1);
  await model.move(1);
  assert.equal(model.selection, undefined);
  t.mock.timers.tick(59_000);
  model.answer(0);
  t.mock.timers.tick(59_999);
  assert.equal(model.current.id, '2');
  t.mock.timers.tick(1);
  assert.equal(model.current.id, '3');
  await model.move(-1);
  assert.equal(model.selection, undefined);
  model.answer(2);
  model.setVisible(false);
  const reopened = await make();
  assert.equal(reopened.selection, undefined);
  assert.deepEqual(reopened.current.quiz, sampleQuiz);
  reopened.setVisible(false);
});

test('corrupt options cannot replace a plain message or crash older history', () => {
  for (const quiz of [null, { ...sampleQuiz, correct: -1 }, { ...sampleQuiz, correct: 3 },
    { ...sampleQuiz, choices: ['A','a ', 'b'] }, { ...sampleQuiz, choices: ['A','B'] }]) {
    assert.deepEqual(parseRoboHistory({ messages: [{ ...message(1), quiz }], more: false }).messages, [message(1)]);
  }
});

test('one quiz request includes explanations aligned with all three shuffled choices', async () => {
  const prompt = { question: '행사 효과를 보려면 작년의 어느 기간과 매출을 비교할까?', clue: '같은 달',
    answer: sampleQuiz.choices[1], traps: [sampleQuiz.choices[0], sampleQuiz.choices[2]], explanation: sampleQuiz.explanation };
  const source = '행사는 매년 같은 달에 열린다. 같은 달의 매출을 비교하면 계절의 영향을 줄일 수 있다. '.repeat(4);
  const saved = [];
  let calls = 0;
  const feedback = ['다음 달에는 계절이 바뀔 수 있어.', sampleQuiz.explanation, '연간 매출에는 행사가 없던 달도 섞여.'];
  const run = () => generateRoboIdea({
    resolveModel: async () => ({ model: 'qwen/qwen4-35b-a3b', baseUrl: 'http://example.test/v1' }),
    ocr: { pdfPageCount: async () => 1, readReferencePage: async () => source },
    store: {
      source: async () => ({ title: '매출' }), clips: async () => [], comments: async () => [],
      feedback: noCard,
      robo: { recent: async () => [roboTurn(1)], excerpts: async () => [], save: async (_, page, draft) => saved.push({ page, ...draft }) },
    },
    request: async (_url, init) => {
      const payload = JSON.parse(init.body);
      assertKoreanBias(payload);
      calls++;
      const out = { kind: 'quiz', ...prompt, missed: [feedback[0], feedback[2]] };
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(out) } }] });
    },
  }, { folder: 'a', filename: 'sales.pdf' }, { page: 1, language: 'ko' });
  await run();
  assert.deepEqual(saved, [{ page: 1, text: prompt.question, quiz: { ...sampleQuiz, feedback }, meta: { level: 1, form: 'case', clue: '같은 달', missed: [feedback[0], null, feedback[2]] } }]);
  const history = parseRoboHistory({ messages: [{ id: '9', ...saved[0] }], more: false });
  assert.deepEqual(history.messages[0].quiz.feedback, feedback);
  assert.equal(calls, 1);
  feedback[0] = '33쪽에서만 확인할 수 있어.';
  assert.equal(await run(), null);
  assert.equal(saved.length, 1);
});

test('clients cannot prescribe or exclude categories', () => {
  assert.ok(sparsePage('참고문헌\n' + 'Title, Press, 2023\n'.repeat(13)));
  for (const bad of [{ request: 'quiz' }, { disabled: ['core'] }, { request: 'line' }, { depth: 4 }, { disabled: ['all'] }, { length: '1' }])
    assert.equal(parseRoboInput({ page: 1, language: 'ko', ...bad }), null);
});

test('a silent Robo stream releases the lights without retrying or losing the displayed bubble', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  t.mock.method(performance, 'now', () => Date.now());
  let calls = 0, cancelled = 0;
  const model = new RoboModel('/robo', async (url, init) => {
    if (!init.body) return Response.json({ messages: [message(2)], more: false });
    calls++;
    return new Response(new ReadableStream({ cancel() { cancelled++; } }), {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  model.follow(2, 'ko');
  model.setVisible(true);
  await flush();
  const tick = async ms => { t.mock.timers.tick(ms); await flush(); };
  await tick(59_999);
  assert.equal(model.generating, true);
  await tick(1);
  assert.equal(cancelled, 1);
  assert.equal(model.current.id, '2');
  assert.equal(model.generating, false);
  await tick(600_000);
  assert.equal(calls, 1);
  assert.equal(cancelled, 1);
});

test('keepalives extend the wait and a single result ends loading even without EOF', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let stream;
  const model = new RoboModel('/robo', async (_url, init) => {
    if (!init.body) return Response.json({ messages: [message(6)], more: false });
    return new Response(new ReadableStream({ start(controller) { stream = controller; } }), {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  model.follow(6, 'ko');
  model.setVisible(true);
  await flush();
  for (let i = 0; i < 6; i++) {
    t.mock.timers.tick(15_000);
    stream.enqueue(new TextEncoder().encode(': keep-alive\n\n'));
    await flush();
    assert.equal(model.generating, true);
  }
  stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ ...message(7), page: 6 }) + '\n\n'));
  await flush();
  assert.equal(model.generating, false);
  assert.equal(model.waitingToRetry, false);
  assert.equal(model.current.id, '6');
});

test('a long generation can send keepalives before the saved bubble arrives', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const model = new RoboModel('/robo?folder=test', async (_url, init) => {
    if (!init.body) return Response.json({ messages: [], more: false });
    if (++calls > 1) return new Promise(() => {});
    return new Response(': keep-alive\n\ndata: ' + JSON.stringify(message(6)) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  model.follow(6, 'ko');
  model.setVisible(true);
  await flush();
  assert.equal(model.current.id, '6');
  assert.equal(calls, 1);
  model.setVisible(false);
});

test('only the last disconnect cancels shared AI work, including queued requests', async () => {
  const queue = new AiModelQueue(1);
  const calls = [];
  let post;
  registerRobo({ get() {}, post(_path, handler) { post = handler; } }, {
    resolveModel: async () => ({ model: 'test', baseUrl: 'http://example.test/v1', requestQueue: queue }),
    ocr: { pdfPageCount: async () => 2, readReferencePage: async () => '가지의 겨울눈' },
    store: {
      source: async () => ({ title: '숲' }), clips: async () => [], comments: async () => [],
      feedback: noCard,
      robo: { latest: async () => [], recent: async () => [], excerpts: async () => [], save: async () => assert.fail('cancelled') },
    },
    request: async (_url, { signal }) => new Promise((_, reject) => {
      calls.push(signal);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  const open = (page, destroyed = false) => {
    const res = new EventEmitter();
    res.destroyed = destroyed;
    const req = { query: { folder: 'a', filename: 'trees.pdf' }, body: { page, language: 'ko' }, get: () => undefined, accepts: () => 'json' };
    const done = post(req, res);
    return { done, close() { res.destroyed = true; res.emit('close'); } };
  };
  await open(1, true).done;
  assert.equal(calls.length, 0);
  const a = open(1), b = open(1);
  await flush();
  assert.equal(calls.length, 1);
  a.close();
  assert.equal(calls[0].aborted, false);
  const queued = open(2);
  await flush();
  assert.equal(queue.waiting, 1);
  queued.close();
  await queued.done;
  assert.equal(queue.waiting, 0);
  b.close();
  assert.equal(calls[0].aborted, true);
  const restored = open(1);
  await Promise.all([a.done, b.done]);
  await flush();
  const second = open(1);
  await flush();
  assert.equal(queue.waiting, 0);
  assert.equal(calls.length, 2);
  restored.close();
  assert.equal(calls[1].aborted, false);
  second.close();
  await Promise.all([restored.done, second.done]);
  assert.equal(calls[1].aborted, true);
  assert.ok(queue.idle);
});

test('legacy history stays visible and an idle page stops polling', async t => {
  t.mock.method(performance, 'now', () => Date.now());
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  let calls = 0;
  const model = new RoboModel('/robo', async (url, init) => {
    if (url.includes('/events')) return new Response(null, { status: 204 });
    if (!init.body) return Response.json({ messages: [message(1)], more: false });
    calls++;
    return Response.json({ redraft: true, idle: true });
  });
  model.follow(1, 'ko');
  model.setVisible(true);
  await flush();
  t.mock.timers.tick(600_000);
  await flush();
  assert.equal(calls, 1);
  assert.equal(model.waitingToRetry, true);
  assert.equal(model.previous, false);
  assert.equal(model.current.id, '1');
  model.follow(2, 'ko');
  t.mock.timers.tick(750);
  await flush();
  assert.equal(calls, 2);
  model.setVisible(false);
});
