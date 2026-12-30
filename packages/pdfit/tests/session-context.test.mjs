import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { manageSessionContext } from '../dist/server/services/sessionContext/index.js';
import * as viewer from '../../pdfit-bot2/dist/server/index.js';
import * as librarian from '../../pdfit-librarian/dist/server/index.js';
import { parseBot2Session } from '../../pdfit-bot2/dist/common/protocol/bot2/index.js';
import { parseLibrarianSession } from '../../pdfit-librarian/dist/common/protocol/librarian/index.js';

const signal = new AbortController().signal;
const limit = 20000;
const policy = summarize => ({ model: 'fixture', systemPrompt: 'reader preference', summarize });
const answer = (state, text) => {
  state.messages.push({ role: 'assistant', content: text });
  Object.assign(state.turn, { answer: text, status: 'complete' });
};
for (const [surface, bot, parse] of [['viewer', viewer, parseBot2Session], ['library', librarian, parseLibrarianSession]]) {
  test(surface + ' crosses 80% twice, reopens and sends only the newest checkpoint', async () => {
    const context = { tabId: randomUUID(), surface };
    const session = { id: randomUUID(), title: 'test', updatedAt: 'today', turns: [] };
    const summaries = [];
    const config = policy(async (_, data) => {
      summaries.push(data);
      return 'checkpoint ' + summaries.length;
    });
    let previous;
    for (const [i, count] of [15999, 16000, 16001, 6000].entries()) {
      const state = bot.newState({ turnId: randomUUID(), sessionId: session.id, question: 'QUESTION-' + i, context }, session, 'owner', previous);
      const wire = bot.modelMessages(state, [], limit);
      if (i >= 2) {
        assert.equal(wire.length, 3);
        assert.match(wire[1].content, new RegExp('checkpoint ' + (i - 1)));
        assert.match(wire[2].content, /Current PDFit context/);
        assert.doesNotMatch(JSON.stringify(wire), /QUESTION-0|ANSWER-0/);
      }
      answer(state, 'ANSWER-' + i + ' detail'.repeat(100));
      await manageSessionContext(state, [], limit, signal, 'answer',
        { promptTokens: count - 500, completionTokens: 500 }, '', () => {}, config);
      assert.equal(state.turn.contextUsage.compactions, Math.min(i, 2));
      if (!i) assert.equal(state.turn.contextUsage.used, 15999);
      session.turns.push(state.turn);
      previous = structuredClone({ state });
    }
    assert.equal(summaries.length, 2);
    assert.match(summaries[1], /checkpoint 1/);
    assert.match(summaries[1], /QUESTION-2/);
    assert.doesNotMatch(summaries[1], /QUESTION-[01]|ANSWER-[01]/);
    assert.equal(parse(session).turns.length, 4);
    assert.match(session.turns[0].answer, /^ANSWER-0/);
    session.turns[0].contextUsage.limit = -1;
    assert.equal(parse(session), null);
  });
}

test('an older session uses its last provider count before the first new request', async () => {
  const context = { surface: 'viewer', tabId: randomUUID() };
  const state = viewer.newState({ turnId: randomUUID(), question: 'old', context }, null, 'one', null);
  answer(state, 'old answer '.repeat(200));
  state.turn.rounds = [{ promptTokens: 15500, completionTokens: 500 }];
  const run = viewer.newState({ turnId: randomUUID(), question: 'new', context }, null, 'two', { state });
  await manageSessionContext(run, [], limit, signal, 'input', undefined, ' screen', () => {}, policy(async () => 'notes'));
  assert.equal(run.turn.contextUsage.compactions, 1);
  assert.doesNotMatch(JSON.stringify(viewer.modelMessages(run, [], limit)), /old answer/);
});

test('a tool batch stays paired, expired screen references are replaced and the digest restarts', async () => {
  const context = { surface: 'viewer', tabId: randomUUID() };
  const state = viewer.newState({ turnId: randomUUID(), question: 'old', context }, null, 'one', null);
  answer(state, 'past'.repeat(3000));
  const run = viewer.newState({ turnId: randomUUID(), question: 'active', context }, null, 'two', { state });
  viewer.modelMessages(run, [], limit);
  const call = { id: 'a', type: 'function', function: { name: 'read', arguments: '{}' } };
  run.messages.push({ role: 'assistant', content: null, tool_calls: [call] });
  let source;
  const config = policy(async (_, data) => { source = data; return 'old notes'; });
  await manageSessionContext(run, [], limit, signal, 'tools', { promptTokens: 16000 }, '', () => {}, config);
  assert.equal(source, undefined);
  run.messages.push({ role: 'tool', tool_call_id: 'a', content: 'receipt' });
  run.fullResults = { 5: 'full' };
  const measure = await manageSessionContext(run, [], limit, signal, 'input', undefined, ' current screen', () => {}, config);
  const input = viewer.modelMessages(run, [], limit, measure);
  assert.doesNotMatch(source, /active|receipt/);
  assert.deepEqual(input.map(m => m.role), ['system','assistant','user','assistant','tool']);
  assert.equal(input[2].content, 'active current screen');
  assert.equal(input[3].tool_calls[0].id, input[4].tool_call_id);
  assert.equal(run.fullResults[4], 'full');
  run.messages[1].content = 'altered';
  assert.throws(() => viewer.modelMessages(run, [], limit), /prefix mismatch/);
});

test('failure and cancellation leave the answer and the full input recoverable', async () => {
  const state = viewer.newState({ turnId: randomUUID(), question: 'hello', context: { surface: 'viewer' } }, null, 'one', null);
  answer(state, 'verified '.repeat(1000));
  const before = structuredClone(state.messages);
  const abort = new AbortController();
  const compact = summarize => manageSessionContext(state, [], limit, abort.signal, 'answer',
    { promptTokens: 17000 }, '', () => {}, policy(summarize));
  for (const summarize of [async () => '  ', async () => { throw new Error('offline'); }, async () => 'x'.repeat(24000)]) {
    await compact(summarize);
    assert.equal(state.turn.contextUsage.failed, true);
    assert.deepEqual(state.messages, before);
  }
  await assert.rejects(compact(async () => { abort.abort(); return 'stale'; }), /abort/i);
  assert.deepEqual(state.messages, before);
});

test('long input without usage data folds chunks in order and keeps image bytes out of summary prompts', async () => {
  const state = viewer.newState({ turnId: randomUUID(), question: 'head', context: { surface: 'viewer' },
    images: [{ name: 'x', base64: 'image-secret', mimeType: 'image/png' }] }, null, 'one', null);
  answer(state, '본문'.repeat(20000) + 'tail');
  const parts = [];
  await manageSessionContext(state, [], limit, signal, 'answer', undefined, '', () => {},
    policy(async (_, data) => { parts.push(data); return 'part-' + parts.length; }));
  assert.ok(parts.length > 1);
  assert.match(parts[0], /head/);
  assert.match(parts[1], /part-1/);
  assert.match(parts.at(-1), /tail/);
  assert.doesNotMatch(parts.join(''), /image-secret/);
  assert.equal(state.turn.contextUsage.estimated, true);
  assert.equal(state.turn.contextUsage.compactions, 1);
});
