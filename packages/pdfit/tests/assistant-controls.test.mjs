import assert from 'node:assert/strict';
import test from 'node:test';
import { runAssistantCommentsAction } from '../dist/front/components/book-comments/assistantComments.js';

function panel() {
  const quiz = { choices: ['A', 'B'], correct: 1 };
  return {
    mode: 'read', filter: 'latest', loading: false, quizAnswers: new Map(),
    page: { total: 1, comments: [{ id: 'c1', updatedAt: 't', body: 'Which?', quiz }] },
    setFilter(filter) { this.filter = filter; },
    answerQuiz(key, choice) { if (choice === undefined) this.quizAnswers.delete(key); else this.quizAnswers.set(key, choice); },
  };
}

test('the bot answers and retries a comment quiz through the panel model', async () => {
  const model = panel();
  assert.deepEqual(await runAssistantCommentsAction(model, { operation: 'answer', commentId: 'c1', choice: 1 }),
    { commentId: 'c1', choice: 1, correct: true });
  assert.equal(model.quizAnswers.get('c1:t'), 1);
  await runAssistantCommentsAction(model, { operation: 'retry', commentId: 'c1' });
  assert.equal(model.quizAnswers.size, 0);
  await assert.rejects(runAssistantCommentsAction(model, { operation: 'answer', commentId: 'c1', choice: 2 }));
  const state = await runAssistantCommentsAction(model, { operation: 'filter', filter: 'current' });
  assert.equal(state.filter, 'current');
});

test('comment controls need an open list', async () => {
  await assert.rejects(runAssistantCommentsAction({ ...panel(), page: null }, { operation: 'state' }));
});
