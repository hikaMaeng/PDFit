import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPostgresMetadataStore } from '../dist/server/postgres/index.js';
import { createPostgresBookBot } from '../dist/server/postgres/bookBot.js';
import { schemaPool } from './fixtures/schemaPool.mjs';

test('PostgreSQL keeps a comment quiz and the robot message mark', { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async (t) => {
  const pool = await schemaPool(t);
  const root = await mkdtemp(path.join(os.tmpdir(), 'pdfit-comment-quiz-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await createPostgresMetadataStore(pool, root);
  await store.ensureSchema();
  const book = { folder: 'Library', filename: 'a.pdf' };
  await store.syncBooks([{ ...book, size: 1, modified_at: new Date().toISOString() }]);
  const robo = createPostgresBookBot(pool, store).robo;
  const quiz = { choices: ['a', 'b', 'c'], correct: 2 };
  const saved = await robo.save(book, 4, { text: 'Which?', quiz, meta: {} });
  assert.equal((await robo.latest(book, 1))[0].commented, false);

  const id = randomUUID();
  const created = await store.bookComments.createBookComment(book, { id, body: 'Which?', referencePages: [4], quiz, roboId: saved.id });
  assert.equal(created.source, 'robo');
  assert.deepEqual(created.quiz, quiz);
  assert.equal((await robo.latest(book, 1))[0].commented, true);

  assert.deepEqual((await store.bookComments.updateBookComment(book, { id, body: 'Edited?' })).quiz, quiz);
  assert.equal(await store.bookComments.updateBookComment(book, { id, body: '  ' }), null, 'a kept quiz keeps its question');
  const plain = await store.bookComments.updateBookComment(book, { id, body: 'Plain', quiz: null });
  assert.equal(plain.quiz, undefined);
  assert.equal(plain.source, 'robo');
  await store.bookComments.deleteBookComment(book, id);
  assert.equal((await robo.latest(book, 1))[0].commented, true, 'deleting the comment keeps the mark');

  const own = await store.bookComments.createBookComment(book, { id: randomUUID(), body: 'mine' });
  assert.equal(own.source, undefined);
});
