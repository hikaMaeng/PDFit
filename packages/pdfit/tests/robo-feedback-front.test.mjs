import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { RoboModel, runAssistantRoboAction } from '../dist/front/components/book-bot/robo/model.js';
import * as resource from '../dist/front/components/book-bot/robo/resource.js';
import { bookBotMessages } from '../dist/front/i18n/bookBotMessages.js';
import { ROBO_EVENT_BATCH, ROBO_REASONS, parseRoboEvents } from '../dist/common/protocol/book-bot/roboFeedback.js';

const message = n => ({ id: String(n), text: 'Idea ' + n, page: n });
const quiz = { choices: ['A', 'B', 'C'], correct: 1, explanation: 'Because.' };
const guide = (id, extra) => ({ id: String(id), scope: 'book', when: 'all', do: 'Do ' + id, why: 'Seen twice', by: 'robo', used: 3, good: 2, bad: 1, ...extra });
const cardOf = extra => ({ guides: [guide(1), guide(2, { scope: 'reader', by: 'reader' })],
  quiz: { level: 2, form: 'spot', retry: false }, pending: 3, reflecting: false, reflectedAt: null, ...extra });
const saved = () => new Response(null, { status: 204 });

/** A reader looking at the newest bubble of `history`. `reply` answers event, card and reflect requests. */
async function reading(t, history = [message(1)], more = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  t.mock.method(performance, 'now', () => Date.now());
  const sent = [];
  const posts = [];
  const calls = [];
  const reply = { events: saved, card: () => Response.json(cardOf()) };
  const model = new RoboModel('/api/book-bot/robo?folder=a&filename=b.pdf', async (url, init = {}) => {
    const path = url.split('?')[0].replace('/api/book-bot/robo', '');
    if (path === '/events') {
      const body = JSON.parse(init.body);
      assert.ok(parseRoboEvents(body), 'the server accepts the batch');
      sent.push({ url, keepalive: init.keepalive, ...body });
      calls.push('events');
      return reply.events();
    }
    if (path) {
      const call = { path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined };
      calls.push(call);
      return reply.card(call);
    }
    if (!init.body) return Response.json(url.includes('&before=') ? { messages: [], more: false } : { messages: history.map(m => ({ ...m, lesson: 'core', page: 2 })), more });
    return new Promise(resolve => posts.push({ finish: (n, extra) => resolve(Response.json({ ...message(n), ...extra })) }));
  });
  model.follow(2, 'ko');
  model.setVisible(true);
  await flush();
  const tick = async ms => { t.mock.timers.tick(ms); for (let i = 0; i < 6; i++) await flush(); };
  const events = () => sent.flatMap(batch => batch.events);
  return { model, sent, posts, calls, reply, tick, events, close: () => model.setVisible(false) };
}
const brief = list => list.map(event => [event.type, event.messageId, event.detail]);

test('a rating is saved at once; reasons and a note follow as later events and clearing sends zero', async t => {
  const { model, sent, events, tick, close } = await reading(t, [message(1), message(2)]);
  assert.equal(model.rate(1), true);
  assert.equal(model.current.rating, 1);
  assert.deepEqual(model.feedback, { value: 1, reasons: [], thanked: false });
  await tick(800);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].language, 'ko');
  assert.equal(sent[0].url, '/api/book-bot/robo/events?folder=a&filename=b.pdf');
  assert.equal(sent[0].keepalive, false);
  assert.deepEqual(brief(sent[0].events), [['rated', '2', { value: 1, reasons: [] }]]);

  assert.equal(model.toggleReason('obvious'), false);
  model.toggleReason('fresh');
  model.toggleReason('fun');
  model.toggleReason('fresh');
  assert.equal(model.sendNote(' '), false);
  assert.equal(model.sendNote('x'.repeat(301)), false);
  assert.equal(model.sendNote('  예시를 더 들어 줘  '), true);
  assert.equal(model.feedback.thanked, true);
  await tick(800);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].events.length, 4);
  assert.deepEqual(sent[1].events.at(-1).detail, { value: 1, reasons: ['fun'], note: '예시를 더 들어 줘' });

  model.rate(-1);
  assert.equal(model.current.rating, -1);
  assert.deepEqual(model.feedback.reasons, []);
  model.rate(-1);
  assert.equal('rating' in model.current, false);
  assert.equal(model.feedback, undefined);
  await tick(800);
  assert.deepEqual(events().slice(-2).map(event => event.detail), [{ value: -1, reasons: [] }, { value: 0, reasons: [] }]);
  const keys = events().map(event => event.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.every(key => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(key)));
  close();
});

test('the reaction row holds the next bubble, closes by itself when left alone and stays while a note is written', async t => {
  const { model, posts, tick, close } = await reading(t);
  posts[0].finish(2);
  await tick(10_000);
  model.rate(-1);
  await tick(19_999);
  assert.ok(model.feedback);
  model.holdNote(true);
  await tick(300_000);
  assert.ok(model.feedback);
  assert.equal(model.current.id, '1');
  model.holdNote(false);
  await tick(19_999);
  assert.ok(model.feedback);
  await tick(1);
  assert.equal(model.feedback, undefined);
  assert.equal(model.current.rating, -1);
  await tick(59_999);
  assert.equal(model.current.id, '1');
  await tick(1);
  assert.equal(model.current.id, '2');
  model.rate(1);
  await model.move(-1);
  assert.equal(model.feedback, undefined);
  close();
});

test('a quiz the bot answered is not reported as left unanswered', async t => {
  const { model, events, tick } = await reading(t, [{ ...message(1), quiz: { choices: ['a', 'b', 'c'], correct: 1, explanation: 'x' } }]);
  await tick(5000);
  model.answer(1, false);
  model.setVisible(false);
  await tick(3000);
  assert.deepEqual(brief(events()), []);
});

test('seen is reported once per display, skips a glance and is handed over with keepalive when the view goes away', async t => {
  const { model, sent, events, tick } = await reading(t, [message(1), message(2)]);
  await tick(1000);
  await model.move(-1);
  await tick(5000);
  assert.deepEqual(brief(events()), [['revisited', '1', {}]]);
  model.setVisible(false);
  await tick(0);
  assert.deepEqual(brief(sent.at(-1).events), [['seen', '1', { ms: 5000 }]]);
  assert.equal(sent.at(-1).keepalive, true);
  await tick(60_000);
  model.setVisible(true);
  await tick(3000);
  model.setVisible(false);
  model.setVisible(true);
  await model.move(1);
  await tick(2000);
  model.setMinimized(true);
  await tick(1000);
  model.setMinimized(false);
  await tick(4000);
  model.setVisible(false);
  await tick(1000);
  assert.deepEqual(brief(events()), [['revisited', '1', {}], ['seen', '1', { ms: 5000 }], ['seen', '2', { ms: 2000 }]]);
});

test('quiz answers count attempts for this tab and the choices pressed by the bot are not recorded', async t => {
  const { model, events, tick, close } = await reading(t, [{ ...message(1), quiz }]);
  model.answer(0);
  model.tryAgain();
  const state = await runAssistantRoboAction(model, { operation: 'answer', choice: 1 });
  assert.equal(state.selected, 1);
  model.tryAgain();
  model.answer(2);
  await tick(800);
  assert.deepEqual(brief(events()), [['answered', '1', { choice: 0, attempt: 1 }], ['answered', '1', { choice: 2, attempt: 3 }]]);
  close();
});

test('dismissing shows the neighbour, can be undone for ten seconds and survives being the only bubble', async t => {
  const { model, posts, events, tick, close } = await reading(t, [message(1), message(2), message(3)]);
  await model.move(-1);
  assert.equal(model.dismiss(), true);
  assert.equal(model.current.id, '3');
  assert.equal(model.canUndo, true);
  await tick(9_999);
  assert.equal(model.canUndo, true);
  await tick(1);
  assert.equal(model.canUndo, false);
  assert.equal(model.undoDismiss(), false);
  model.dismiss();
  assert.equal(model.current.id, '1');
  assert.equal(model.next, false);
  assert.equal(model.undoDismiss(), true);
  assert.equal(model.current.id, '3');
  assert.equal(model.previous, true);
  await model.move(-1);
  assert.equal(model.current.id, '1');
  await tick(800);
  assert.deepEqual(brief(events()).filter(([type]) => type !== 'seen'),
    [['revisited', '2', {}], ['dismissed', '2', {}], ['dismissed', '3', {}], ['restored', '3', {}], ['revisited', '1', {}]]);
  close();
  assert.equal(posts.length, 1);
});

test('dismissing the only bubble leaves the undo offer and the next bubble takes its place', async t => {
  const only = await reading(t);
  only.model.dismiss();
  assert.equal(only.model.current, undefined);
  assert.equal(only.model.canUndo, true);
  assert.equal(only.model.previous, false);
  assert.equal(only.model.dismiss(), false);
  only.posts[0].finish(5);
  await only.tick(0);
  assert.equal(only.model.current.id, '5');
  only.model.undoDismiss();
  assert.equal(only.model.current.id, '1');
  assert.equal(only.model.next, true);
  only.close();
});

test('a failed batch is retried with the same keys, then dropped; only a lost rating or dismissal is shown', async t => {
  const { model, sent, reply, tick, close } = await reading(t, [message(1), message(2)]);
  reply.events = () => new Response(null, { status: 503 });
  model.rate(1);
  await tick(800);
  for (const wait of [2_000, 8_000, 30_000]) {
    assert.equal(model.feedbackFailed, false);
    await tick(wait - 1);
    const before = sent.length;
    await tick(1);
    assert.equal(sent.length, before + 1);
  }
  assert.equal(sent.length, 4);
  assert.equal(new Set(sent.map(batch => batch.events[0].key)).size, 1);
  assert.equal(model.feedbackFailed, true);
  assert.equal('rating' in model.current, false);
  assert.equal(model.feedback, undefined);
  await tick(600_000);
  assert.equal(sent.length, 4);

  reply.events = saved;
  model.rate(1);
  assert.equal(model.feedbackFailed, false);
  await tick(800);
  reply.events = () => new Response(null, { status: 400 });
  model.rate(-1);
  await tick(800);
  assert.equal(sent.length, 6);
  assert.equal(model.feedbackFailed, true);
  assert.equal(model.current.rating, 1);

  await model.move(-1);
  assert.equal(model.feedbackFailed, false);
  await tick(800);
  assert.equal(sent.at(-1).events.every(event => event.type === 'seen' || event.type === 'revisited'), true);
  assert.equal(model.feedbackFailed, false);
  close();
});

test('the outbox is bounded, drops seen first and is sent in batches of at most fifty', async t => {
  const { model, sent, events, tick, close } = await reading(t, [message(1), message(2)]);
  await tick(2000);
  await model.move(-1);
  for (let i = 0; i < 260; i++) model.setRating(1);
  await tick(800);
  assert.equal(events().length, 200);
  assert.ok(sent.every(batch => batch.events.length <= ROBO_EVENT_BATCH));
  assert.equal(sent.length, 4);
  assert.equal(events().some(event => event.type === 'seen'), false);
  assert.equal(events().every(event => event.type === 'rated'), true);
  close();
});

test('a new bubble waits its full display interval before requesting the next one', async t => {
  const { model, posts, tick, close } = await reading(t);
  assert.equal(posts.length, 1);
  posts[0].finish(2);
  await tick(30_000);
  assert.equal(posts.length, 1);
  assert.equal(model.current.id, '1');
  await tick(30_000);
  assert.equal(model.current.id, '2');
  await tick(59_999);
  assert.equal(posts.length, 1);
  await tick(1);
  assert.equal(posts.length, 2);
  posts[1].finish(3);
  await tick(0);
  await tick(1);
  assert.equal(model.current.id, '3');
  assert.equal(posts.length, 2);
  close();
});

test('requests use the fetch installed when they are made, so the account header also covers the keepalive batch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  t.mock.method(performance, 'now', () => Date.now());
  const model = new RoboModel('/api/book-bot/robo?folder=a&filename=b.pdf');
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    seen.push({ url, keepalive: init.keepalive });
    if (url.includes('/events')) return saved();
    return init.body ? new Promise(() => {}) : Response.json({ messages: [{ ...message(1), lesson: 'core' }], more: false });
  });
  model.follow(1, 'ko');
  model.setVisible(true);
  await flush();
  t.mock.timers.tick(2000);
  model.setVisible(false);
  await flush();
  assert.deepEqual(seen.at(-1), { url: '/api/book-bot/robo/events?folder=a&filename=b.pdf', keepalive: true });
});

test('the reader card loads when opened, after waiting reactions are delivered, and follows every change', async t => {
  const { model, calls, reply, tick, close } = await reading(t);
  const card = model.card;
  model.rate(1);
  assert.equal(await model.openCard(), true);
  assert.deepEqual(calls.map(call => call.path ?? call), ['/card', 'events', '/card']);
  assert.equal(card.opened, true);
  assert.equal(card.card.pending, 3);
  assert.equal(card.canReflect, true);

  calls.length = 0;
  assert.equal(await card.add({ do: ' ', when: 'all', scope: 'book' }), false);
  assert.equal(await card.add({ do: ' 예시를   먼저 들어 ', when: 'line', scope: 'reader' }), true);
  assert.equal(await card.edit('1', { do: '짧게 말해', when: 'quiz' }), true);
  assert.equal(await card.remove('2'), true);
  assert.deepEqual(calls, [
    { path: '/card', method: 'POST', body: { do: '예시를 먼저 들어', when: 'line', scope: 'reader' } },
    { path: '/card/1', method: 'PATCH', body: { do: '짧게 말해', when: 'quiz' } },
    { path: '/card/2', method: 'DELETE', body: undefined },
  ]);
  reply.card = () => new Response(null, { status: 409 });
  assert.equal(await card.add({ do: '한 줄 더', when: 'all', scope: 'book' }), false);
  assert.equal(card.error, 'full');
  reply.card = () => new Response(null, { status: 500 });
  assert.equal(await card.remove('1'), false);
  assert.equal(card.error, 'save');

  calls.length = 0;
  reply.card = call => call.path === '/reflect' ? Response.json(cardOf({ pending: 0, reflectedAt: '2026-12-25T01:00:00.000Z' })) : Response.json(cardOf());
  assert.equal(await card.reflect('ko'), true);
  assert.deepEqual(calls, [{ path: '/reflect', method: 'POST', body: { language: 'ko' } }]);
  assert.equal(card.error, undefined);
  assert.equal(card.card.reflectedAt, '2026-12-25T01:00:00.000Z');
  assert.equal(card.canReflect, false);
  assert.equal(await card.reflect('ko'), false);
  assert.equal(calls.length, 1);

  await card.load();
  reply.card = call => call.path === '/reflect' ? new Response(null, { status: 503 }) : Response.json(cardOf());
  assert.equal(await card.reflect('ko'), false);
  assert.equal(card.error, 'reflect');
  assert.equal(card.reflecting, false);

  reply.card = () => Response.json(cardOf({ reflecting: true }));
  await card.load();
  assert.equal(card.reflecting, true);
  assert.equal(card.canReflect, false);
  calls.length = 0;
  await tick(3000);
  assert.equal(calls.length, 1);
  card.close();
  await tick(30_000);
  assert.equal(calls.length, 1);
  reply.card = () => new Response('{}', { status: 200 });
  assert.equal(await card.open(), false);
  assert.equal(card.error, 'load');
  close();
});

test('the bot rates, dismisses and keeps the card through the same model, with readable refusals', async t => {
  const { model, calls, events, reply, tick, close } = await reading(t, [message(1), message(2)]);
  const run = args => runAssistantRoboAction(model, args);
  let state = await run({ operation: 'like', reasons: ['fresh'], note: '이런 연결을 더 보여 줘' });
  assert.equal(state.message.rating, 1);
  assert.deepEqual(state.message.reasons, ['fresh']);
  assert.equal(state.delivered, true);
  assert.deepEqual(events().at(-1).detail, { value: 1, reasons: ['fresh'], note: '이런 연결을 더 보여 줘' });
  await assert.rejects(run({ operation: 'dislike', reasons: ['fresh'] }), /obvious, hard, wrong, tone, offtopic/);
  await assert.rejects(run({ operation: 'like', note: 'x'.repeat(301) }), /note must be text/);
  await assert.rejects(run({ operation: 'clear_rating', note: 'why' }), /no note/);
  assert.equal((await run({ operation: 'state' })).message.rating, 1);
  assert.equal((await run({ operation: 'clear_rating' })).message.rating, 0);

  state = await run({ operation: 'dismiss' });
  assert.equal(state.message.text, 'Idea 1');
  assert.equal(state.canUndoDismiss, true);
  state = await run({ operation: 'undo_dismiss' });
  assert.equal(state.message.text, 'Idea 2');
  await assert.rejects(run({ operation: 'undo_dismiss' }), /no dismissed message/);
  assert.deepEqual(events().slice(-2).map(event => event.type), ['dismissed', 'restored']);

  state = await run({ operation: 'card' });
  assert.equal(state.card.open, true);
  assert.equal(state.card.guides.length, 2);
  assert.deepEqual(state.card.quiz, { level: 2, form: 'spot', retry: false });
  calls.length = 0;
  await assert.rejects(run({ operation: 'card_add' }), /Give text/);
  await assert.rejects(run({ operation: 'card_add', text: '짧게', when: 'page' }), /line, core, concept, compare, condition, example, steps, quiz, all/);
  await run({ operation: 'card_add', text: '짧게 말해' });
  await run({ operation: 'card_edit', guideId: '1', when: 'quiz' });
  await assert.rejects(run({ operation: 'card_edit', guideId: '1', scope: 'reader' }), /scope of a line cannot change/);
  await assert.rejects(run({ operation: 'card_edit', guideId: '9', text: '없는 줄' }), /No line has that guideId/);
  await assert.rejects(run({ operation: 'card_remove', guideId: 'first' }), /Give guideId/);
  await run({ operation: 'card_remove', guideId: '2' });
  assert.deepEqual(calls.filter(call => call.method !== 'GET'), [
    { path: '/card', method: 'POST', body: { do: '짧게 말해', when: 'all', scope: 'book' } },
    { path: '/card/1', method: 'PATCH', body: { do: 'Do 1', when: 'quiz' } },
    { path: '/card/2', method: 'DELETE', body: undefined },
  ]);
  state = await run({ operation: 'reflect' });
  assert.equal(calls.at(-1).path, '/reflect');
  assert.equal(state.card.pending, 3);
  reply.card = () => Response.json(cardOf({ pending: 0 }));
  await assert.rejects(run({ operation: 'reflect' }), /No reactions are waiting/);
  assert.equal((await run({ operation: 'card_close' })).card.open, false);
  await assert.rejects(run({ operation: 'explode' }), /Unknown companion operation/);
  await tick(0);
  close();
});

test('every robot message has twelve languages and every reason and card value has a label', () => {
  const keys = Object.keys(bookBotMessages).filter(key => key.startsWith('robo'));
  assert.ok(keys.length > 60);
  for (const key of keys) {
    assert.equal(bookBotMessages[key].length, 12, key);
    assert.ok(bookBotMessages[key].every(text => typeof text === 'string' && text.trim()), key);
  }
  for (const name of ['roboCardCounts', 'roboCardLevel', 'roboCardForm', 'roboCardPending', 'roboCardReflected']) {
    const fields = text => (text.match(/\{\w+\}/g) ?? []).sort().join();
    assert.ok(bookBotMessages[name].every(text => fields(text) === fields(bookBotMessages[name][0])), name);
  }
  const used = Object.values(resource).flatMap(map => Object.values(map)).filter(key => key.startsWith('robo'));
  assert.deepEqual(used.filter(key => !(key in bookBotMessages)), []);
  assert.deepEqual(Object.keys(resource.ROBO_REASON).sort(), [...ROBO_REASONS.good, ...ROBO_REASONS.bad].sort());
  assert.deepEqual(Object.keys(bookBotMessages).filter(key => key.startsWith('roboReason')).length, 8);
});
