import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { BookBotSessionModel } from '../dist/front/components/book-bot/sessionModel.js';

function chat(t, fresh = false) {
  const session = { id: randomUUID(), createdAt: new Date().toISOString(), title: 'Test', turns: [] };
  const model = new BookBotSessionModel({
    url: (path, id) => path + '/' + (id ?? ''),
    snapshotViewer() {}, embeddedOutline() {}, sessionChanged() {},
  }, session.id, fresh ? null : { ...session, turns: [] });
  const attempts = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.method === 'POST') {
      const input = JSON.parse(init.body);
      attempts.push(input);
      if (fresh) session.id = input.turnId;
      return new Response(null, { status: 502 });
    }
    return url.endsWith(session.id) ? Response.json({ session }) : new Response(null, { status: 404 });
  });
  model.edit('Question');
  return { session, model, attempts };
}

async function refresh(model) {
  model.refresh();
  await new Promise(resolve => setImmediate(resolve));
}

test('closing a Bot error keeps the draft, attachment and retry identity', async t => {
  const { model, attempts } = chat(t);
  model.images.push({ name: 'a.png', mimeType: 'image/png', base64: 'YQ==' });
  await model.send('/test.pdf', 1, 'ko');
  assert.equal(model.error, 'send');
  model.dismissError();
  assert.equal(model.error, null);
  assert.equal(model.draft, 'Question');
  assert.equal(model.images.length, 1);
  await model.send('/test.pdf', 1, 'ko');
  assert.equal(model.error, 'send');
  assert.equal(attempts[1].turnId, attempts[0].turnId);
  await model.addImages([{ type: 'text/plain', name: 'a.txt' }]);
  assert.equal(model.imageError, true);
  model.dismissImageError();
  assert.equal(model.imageError, false);
  assert.equal(model.error, 'send');
  assert.equal(model.images.length, 1);
});

test('a late first reply recovers the draft session and removes the duplicate pending turn', async t => {
  const { session, model, attempts } = chat(t, true);
  await model.send('/test.pdf', 1, 'ko');
  assert.equal(model.error, 'send');
  session.turns.push({ id: attempts[0].turnId, question: 'Question', answer: 'Recovered' });
  await refresh(model);
  assert.equal(model.error, null);
  assert.equal(model.draft, '');
  assert.equal(model.pendingTurnId, null);
  assert.deepEqual(model.session, session);
});

test('only new replies clear a stale send error and the next attempt uses the updated revision', async t => {
  const { session, model, attempts } = chat(t);
  session.turns.push({ id: randomUUID(), question: 'First', answer: 'Old reply' });
  await refresh(model);
  await model.send('/test.pdf', 1, 'ko');
  await refresh(model);
  assert.equal(model.error, 'send');
  session.turns.push({ id: randomUUID(), question: '', answer: 'Scan', scanNotice: { page: 1, ok: true } });
  await refresh(model);
  assert.equal(model.error, 'send');
  session.turns.push({ id: randomUUID(), question: 'Other tab', answer: 'Recovered' });
  await refresh(model);
  assert.equal(model.error, null);
  assert.equal(model.draft, 'Question');
  await model.send('/test.pdf', 1, 'ko');
  assert.equal(attempts[1].revision, 3);
  assert.notEqual(attempts[1].turnId, attempts[0].turnId);
});

test('a late reply cannot erase a new draft', async t => {
  const { session, model, attempts } = chat(t);
  await model.send('/test.pdf', 1, 'ko');
  model.edit('New draft');
  session.turns.push({ id: attempts[0].turnId, question: 'Question', answer: 'Recovered' });
  await refresh(model);
  assert.equal(model.error, null);
  assert.equal(model.draft, 'New draft');
});
