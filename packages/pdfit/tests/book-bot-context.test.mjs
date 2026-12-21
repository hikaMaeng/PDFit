import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { lastBookBotUsage, parseBookBotSession, parseBookBotStreamEvent } from '../dist/common/protocol/book-bot/index.js';
import { BookBotSessionModel } from '../dist/front/components/book-bot/sessionModel.js';
import { answerBookQuestion, initialBookBotUsage } from '../dist/server/book-bot/answer.js';

const limit = 65_536;
const model = { baseUrl: 'http://fixture.test/v1', model: 'fixture', contextTokens: limit };
const book = { folder: 'Test', filename: 'Fixture.pdf' };
const question = 'What happens next?';
const answer = 'The next chapter explains.';
const turn = { id: randomUUID(), question, answer };
const session = { id: randomUUID(), title: 'Test', createdAt: new Date().toISOString(), turns: [turn] };
const usage = { used: 29_500, limit, source: 'model' };
const frame = event => 'data: ' + JSON.stringify(event) + '\n\n';
const stream = data => new Response(data, { headers: { 'content-type': 'text/event-stream' } });
const options = {
  model, book, store: {}, source: { title: 'Test', outline: null }, question, turns: [], historySummary: null,
  searchBook: async () => ({ hits: [{ ...book, page: 3, scope: 'page-ocr', snippet: 'Page contents' }] }),
};

test('Empty and legacy chats count only the summary and unsummarized turns', async () => {
  assert.deepEqual(await initialBookBotUsage(null, { ...model, contextTokens: null }), { used: 0, limit: 16_384, source: 'empty' });
  const historySummary = { through: 1, text: 'Summary' };
  const count = answer => initialBookBotUsage({ ...session, historySummary, turns: [{ ...turn, answer }, turn] }, model);
  const result = await count('Short');
  assert.equal(result.source, 'history');
  assert.ok(result.used > 0);
  assert.deepEqual(await count('Long'.repeat(5000)), result);
});

test('Each tool round replaces the previous input and the final SSE usage frame wins', async () => {
  const estimates = [];
  let rounds = 0;
  const result = await answerBookQuestion({
    ...options,
    onProgress: event => { if (event.usage) estimates.push(event.usage); },
    request: async () => {
      if (++rounds === 1) return Response.json({ usage: { total_tokens: 5000 }, choices: [{ finish_reason: 'tool_calls',
        message: { tool_calls: [{ id: 'tool', type: 'function', function: { name: 'search_current_book', arguments: '{"query":"test"}' } }] } }] });
      return stream(frame({ choices: [{ delta: { content: answer }, finish_reason: 'stop' }] }) +
        frame({ choices: [], usage: { total_tokens: usage.used } }) + 'data: [DONE]\n\n');
    },
  });
  assert.equal(estimates.length, 2);
  assert.ok(estimates[1].used > estimates[0].used);
  assert.equal(estimates[0].source, 'estimate');
  assert.deepEqual(result.usage, usage);
});

test('JSON totals override estimates, missing totals include attachments, output and reasoning but no reserves', async () => {
  const run = async (total, tokens, reasoning = '') => answerBookQuestion({
    ...options, images: { parts: [], tokens },
    model: { ...model, preferences: { reasoning: true, reasoningReserve: 3000 } },
    request: async () => Response.json({ usage: { total_tokens: total }, choices: [{ message: { content: answer, reasoning } }] }),
  });
  assert.deepEqual((await run(usage.used, 0)).usage, usage);
  const baseline = (await run(undefined, 0)).usage;
  assert.equal(baseline.source, 'estimate');
  assert.equal((await run(-1, 1234, 'test')).usage.used, baseline.used + 1234 + 2);
  const plain = await answerBookQuestion({ ...options, request: async () => Response.json({ choices: [{ message: { content: answer } }] }) });
  assert.deepEqual(plain.usage, baseline);
});

test('Missing or malformed metadata leaves saved chats and progress readable', () => {
  for (const invalid of [undefined, null, { ...usage, used: -1 }, { ...usage, limit: 0 }, { ...usage, source: 'unknown' }]) {
    assert.deepEqual(parseBookBotSession({ session: { ...session, turns: [{ ...turn, usage: invalid }] }, usage: invalid }), { session });
    assert.deepEqual(parseBookBotStreamEvent({ type: 'progress', phase: 'generating', usage: invalid }), { type: 'progress', phase: 'generating' });
  }
  assert.deepEqual(lastBookBotUsage([{ ...turn, usage }, turn]), usage);
});

test('Live usage stays in its chat, rolls back on failure and survives a saved receipt', async t => {
  const owner = { url: () => '/turns', snapshotViewer() {}, embeddedOutline() {}, sessionChanged() {} };
  const chat = new BookBotSessionModel(owner, session.id, session);
  const other = new BookBotSessionModel(owner, randomUUID());
  const initial = { used: 345, limit, source: 'history' };
  chat.loadUsage(initial);
  const seen = new Set();
  chat.subscribe(() => seen.add(chat.getUsage()?.used));
  let fail = true;
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const id = JSON.parse(init.body).turnId;
    return stream(frame({ type: 'progress', phase: 'generating', usage: { ...usage, used: 900, source: 'estimate' } }) +
      frame({ type: 'progress', phase: 'thinking' }) +
      frame(fail ? { type: 'error', status: 502 } : { type: 'saved', revision: 2, session, turn: { ...turn, id, usage } }));
  });
  chat.edit(question);
  await chat.send('test.pdf', 1, 'en');
  assert.ok(seen.has(900));
  assert.deepEqual(chat.getUsage(), initial);
  fail = false;
  await chat.send('test.pdf', 1, 'en');
  assert.deepEqual(chat.getUsage(), usage);
  assert.deepEqual(new BookBotSessionModel(owner, session.id, chat.session).getUsage(), usage);
  assert.equal(other.getUsage(), undefined);
});
