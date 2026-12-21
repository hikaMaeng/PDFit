import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { RoboModel } from '../dist/front/components/book-bot/robo/model.js';
import { generateRoboIdea, oneIdea } from '../dist/server/book-bot/robo/idea.js';
import { parseRoboHistory, parseRoboInput } from '../dist/common/protocol/book-bot/robo.js';

const message = (n) => ({ id: String(n), text: 'Idea ' + n, page: n });
async function reader(t, initial = [], more = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  t.mock.method(performance, 'now', () => Date.now());
  const posts = [];
  const model = new RoboModel('/robo?folder=test', async (url, init) => {
    if (!init.body) return Response.json(url.includes('&before=') ? { messages: [message(1)], more: false } : { messages: initial, more });
    return new Promise(resolve => posts.push({ ...JSON.parse(init.body), finish: n => resolve(n ? Response.json(message(n)) : new Response(null, {status: 503})) }));
  });
  model.follow(2, 'ko');
  model.setVisible(true);
  await flush();
  return { model, posts, tick: async ms => { t.mock.timers.tick(ms); await flush(); } };
}

test('page turns leave the active request intact, restart immediately at the newest page and queue FIFO', async t => {
  const { model, posts, tick } = await reader(t);
  model.follow(3, 'ko');
  model.follow(7, 'ja');
  assert.deepEqual(posts.map(p => p.page), [2]);
  posts[0].finish(2);
  await flush();
  assert.equal(posts[1].page, 7);
  assert.equal(posts[1].language, 'ja');
  posts[1].finish(7);
  await flush();
  posts[2].finish(8);
  await flush();
  await tick(59_999);
  assert.equal(model.current.page, 2);
  assert.equal(model.next, false);
  await model.move(1);
  await model.move(-1);
  await tick(1);
  assert.equal(model.current.page, 7);
  await tick(60_000);
  assert.equal(model.current.page, 8);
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

test('hidden time does not count and hiding preserves an in-flight result', async t => {
  const { model, posts, tick } = await reader(t, [message(1)]);
  await tick(10_000);
  model.setVisible(false);
  posts[0].finish(2);
  await tick(120_000);
  assert.equal(posts.length, 1);
  model.setVisible(true);
  await tick(49_999);
  assert.equal(model.current.id, '1');
  await tick(1);
  assert.equal(model.current.id, '2');
});

test('offline replay, paginated history and successive quiet five-minute retries', async t => {
  const { model, posts, tick } = await reader(t, [message(2)], true);
  assert.equal(model.current.id, '2');
  posts[0].finish(null);
  await flush();
  await model.move(-1);
  assert.equal(model.current.id, '1');
  assert.equal(model.previous, false);
  model.follow(12, 'ko');
  await tick(299_999);
  assert.equal(posts.length, 1);
  assert.equal(model.current.id, '2');
  await tick(1);
  assert.equal(posts[1].page, 12);
  posts[1].finish(null);
  await flush();
  await tick(300_000);
  posts[2].finish(12);
  await flush();
  await tick(1);
  assert.equal(model.current.id, '12');
});

test('sparse page uses another passage, history and notes, then saves one sentence with the original page', async () => {
  const book = { folder: 'a', filename: 'test.pdf' };
  let saved, evidence;
  const result = await generateRoboIdea({
    resolveModel: async () => ({ model: 'test', baseUrl: 'http://example.test/v1' }),
    library: { ocr: { pdfPageCount: async () => 10, readReferencePage: async (_f,_n,i) => i === 1 ? '목차\n' + 'Chapter '.repeat(30) : '본문'.repeat(90) } },
    store: {
      source: async () => ({ title: 'Test', outline: [{ title: 'Trees', page: 1 }] }),
      clips: async () => [{ page: 3, comment: 'leaf' }], comments: async () => [{ body: 'question' }],
      robo: { latest: async () => [message(1)], excerpts: async () => [],
        save: async (which, page, text) => { saved = which; return { id: '2', page, text }; } },
    },
    request: async (_endpoint, options) => {
      const payload = JSON.parse(options.body);
      assert.equal(payload.stream, true);
      evidence = JSON.parse(payload.messages[1].content);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '잎이 없다면 어떨까요? 다음 문장.' } }] });
    },
  }, book, { page: 2, language: 'ko' });
  assert.equal(evidence.sparse, true);
  assert.equal(evidence.excerpts[0].page, 3);
  assert.equal(evidence.clips[0].text, 'leaf');
  assert.equal(evidence.comments[0], 'question');
  assert.equal(evidence.previous[0], 'Idea 1');
  assert.equal(saved, book);
  assert.deepEqual(result, { id: '2', text: '잎이 없다면 어떨까요?', page: 2 });
});

test('contracts reject malformed items and tool text, preserving decimal points and CJK punctuation', () => {
  assert.equal(oneIdea('3.14를 대입해 볼까요? 두 번째.', 'ko'), '3.14를 대입해 볼까요?');
  assert.equal(oneIdea('どう思う？次です。', 'ja'), 'どう思う？');
  assert.throws(() => oneIdea('<tool_call>oops', 'en'));
  assert.equal(parseRoboInput({ page: 0, language: 'ko' }), null);
  assert.equal(parseRoboHistory({ more: false, messages: [message(2), message(1)] }), null);
});
