import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { RoboModel, roboCommentWriter } from '../dist/front/components/book-bot/robo/model.js';
import { bookCommentsModel } from '../dist/front/components/book-comments/model.js';
import { createBookCommentsRouter } from '../dist/server/routes/bookComments.js';
import { parseBookComment, parseBookCommentQuiz } from '../dist/common/protocol/book-comments/index.js';
import { parseRoboMessage } from '../dist/common/protocol/book-bot/robo.js';

// Change notifications need a window; the channel is left out so the test process can exit.
globalThis.window = Object.assign(new EventTarget(), { localStorage: { setItem() {}, getItem: () => null } });
globalThis.BroadcastChannel = undefined;

const quiz = { choices: ['one', 'two', 'three'], correct: 1, explanation: 'because', feedback: ['no', '', 'no'] };
const stamp = '2026-01-01T00:00:00.000Z';
const uuid = '11111111-1111-4111-8111-111111111111';
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('a comment quiz takes two to six distinct choices and one correct answer', () => {
  assert.deepEqual(parseBookCommentQuiz(quiz), quiz);
  assert.deepEqual(parseBookCommentQuiz({ choices: ['yes', 'no'], correct: 0, explanation: ' ' }), { choices: ['yes', 'no'], correct: 0 });
  for (const bad of [{ choices: ['one'], correct: 0 }, { choices: ['a', 'a'], correct: 0 }, { choices: ['a', ' '], correct: 0 },
    { choices: ['a', 'b'], correct: 2 }, { choices: 'abcdefg'.split(''), correct: 0 }, { choices: ['a', 'b'], correct: 0, feedback: ['x'] }]) {
    assert.equal(parseBookCommentQuiz(bad), null, JSON.stringify(bad));
  }
  const comment = { id: uuid, body: 'Q?', createdAt: stamp, updatedAt: stamp, quiz, source: 'robo' };
  assert.deepEqual(parseBookComment(comment), comment);
  assert.equal(parseBookComment({ ...comment, quiz: { choices: [] } }), null);
  assert.equal(parseRoboMessage({ id: '7', page: 2, text: 't', commented: true }).commented, true);
  assert.equal('commented' in parseRoboMessage({ id: '7', page: 2, text: 't', commented: false }), false);
});

test('the comment route accepts a quiz with its question and a robot message id', async (t) => {
  const calls = [];
  const save = (kind) => async (_book, input) => {
    calls.push([kind, input]);
    return { id: input.id, body: input.body, createdAt: stamp, updatedAt: stamp };
  };
  const app = express();
  app.use(express.json());
  app.use(createBookCommentsRouter({ bookComments: { createBookComment: save('create'), updateBookComment: save('update') } }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const send = async (method, body) => (await fetch(`http://127.0.0.1:${server.address().port}/?folder=f&filename=a.pdf&id=${uuid}`,
    { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status;

  assert.equal(await send('POST', { body: 'Q?', quiz, roboId: '12' }), 201);
  assert.deepEqual(calls.at(-1)[1].quiz, quiz);
  assert.equal(calls.at(-1)[1].roboId, '12');
  assert.equal(await send('POST', { body: 'Q?', quiz: { choices: ['a'], correct: 0 } }), 400);
  assert.equal(await send('POST', { body: ' ', quiz, images: [] }), 400);
  assert.equal(await send('POST', { body: 'x', roboId: '0; drop' }), 400);
  assert.equal(await send('PATCH', { body: 'x', quiz: null, roboId: '12' }), 200);
  assert.equal(calls.at(-1)[1].quiz, null);
  assert.equal('roboId' in calls.at(-1)[1], false);
  assert.equal(await send('PATCH', { body: 'x' }), 200);
  assert.equal('quiz' in calls.at(-1)[1], false);
});

test('the robot copies the shown message into a comment, marks it and may copy it again', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.match(String(url), /page-edit$/);
    return Response.json({ revision: 'r1' });
  });
  let fail = true;
  const writer = roboCommentWriter({ folder: 'f', filename: 'a.pdf' }, async (url, init) => {
    requests.push({ url: new URL(url, 'http://x'), body: JSON.parse(init.body) });
    if (fail) return new Response(null, { status: 500 });
    return Response.json({ id: requests.at(-1).url.searchParams.get('id'), body: 'Q?', createdAt: stamp, updatedAt: stamp }, { status: 201 });
  });
  // Robot quizzes carry a note for every choice.
  const robotQuiz = { ...quiz, feedback: ['no', 'yes', 'no'] };
  const message = { id: '5', page: 21, text: 'Q?', quiz: robotQuiz };
  const model = new RoboModel('/robo?folder=f', async () => Response.json({ messages: [message], more: false }), writer);
  t.after(() => model.setVisible(false));
  model.follow(21, 'ko');
  model.setVisible(true);
  await settle();

  await model.comment();
  assert.equal(model.commentFailed, true);
  assert.equal(model.current.commented, undefined);
  fail = false;
  await model.comment();
  assert.equal(model.commentFailed, false);
  assert.equal(model.current.commented, true);
  const [first, retry] = requests;
  assert.equal(retry.url.searchParams.get('id'), first.url.searchParams.get('id'), 'a retry cannot duplicate the comment');
  assert.deepEqual(retry.body, { body: 'Q?', referencePages: [21], roboId: '5', quiz: robotQuiz });
  await model.comment();
  assert.equal(requests.length, 3);
  assert.notEqual(requests[2].url.searchParams.get('id'), retry.url.searchParams.get('id'));
});

test('the comment editor builds, keeps and removes a quiz', async (t) => {
  const sent = [];
  const stored = { id: uuid, body: 'Old?', createdAt: stamp, updatedAt: stamp, quiz };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).endsWith('/page-edit')) return Response.json({ revision: 'r1' });
    if (!init?.method) return Response.json({ page: 1, total: 1, comments: [stored] });
    sent.push(JSON.parse(init.body));
    return Response.json(stored);
  });
  const model = bookCommentsModel;
  model.open({ folder: 'f', filename: 'quiz.pdf' });
  t.after(() => model.close());
  await settle();

  model.setMode('create');
  model.toggleQuiz();
  model.setChoice(0, 'text', 'yes');
  model.setChoice(2, 'text', 'no');
  await model.save('Question?', '3');
  assert.equal(model.quizError, true, 'no correct answer yet');
  assert.equal(sent.length, 0);
  model.setCorrectChoice(2);
  await model.save('Question?', '3');
  assert.deepEqual(sent.at(-1).quiz, { choices: ['yes', 'no'], correct: 1 }, 'the blank row is dropped');

  await settle();
  model.setMode('edit', uuid);
  assert.deepEqual(model.draftQuiz.choices.map(({ text, note }) => [text, note]), [['one', 'no'], ['two', ''], ['three', 'no']]);
  model.removeChoice(0);
  assert.equal(model.draftQuiz.correct, 0, 'the answer follows its choice');
  model.toggleQuiz();
  await model.save('Plain', '');
  assert.equal(sent.at(-1).quiz, null);
});
