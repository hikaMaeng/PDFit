import { reflectionInput, validateGuideOps } from '../dist/server/book-bot/robo/reflectionPrompt.js';
import { draftLesson } from '../dist/server/book-bot/robo/lesson.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { createPostgresMetadataStore } from '../dist/server/postgres/index.js';
import { createPostgresBookBot } from '../dist/server/postgres/bookBot.js';
import { schemaPool } from './fixtures/schemaPool.mjs';

const skip = !process.env.PDFIT_TEST_DATABASE_URL;
const bookA = { folder: 'Library', filename: 'a.pdf' };
const bookB = { folder: 'Library', filename: 'b.pdf' };
const quiz = { choices: ['a', 'b', 'c'], correct: 1, explanation: 'because' };
const input = (messageId, type, detail = {}) => ({ key: randomUUID(), messageId, type, detail });

async function setup(t) {
  const pool = await schemaPool(t);
  const root = await mkdtemp(path.join(os.tmpdir(), 'pdfit-robo-feedback-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await createPostgresMetadataStore(pool, root);
  await store.ensureSchema();
  await store.ensureSchema();
  await store.syncBooks([bookA, bookB].map(book => ({ ...book, size: 1, modified_at: new Date().toISOString() })));
  const bot = store.bookBot;
  const bubble = (book = bookA, draft = {}) => bot.robo.save(book, 3, { text: 'Bubble', meta: {}, ...draft });
  return { pool, store, bot, robo: bot.robo, feedback: bot.feedback, bubble };
}
// A second server process: its own connections to the same account schema.
async function secondServer(t, pool, store) {
  const { rows: [{ schema }] } = await pool.query('SELECT current_schema() AS schema');
  const other = new pg.Pool({ connectionString: process.env.PDFIT_TEST_DATABASE_URL, max: 2, options: '-c search_path=' + schema });
  t.after(() => other.end());
  return createPostgresBookBot(other, store).feedback;
}

test('Robo visibility belongs to one account and book and survives independent page saves', { skip }, async t => {
  const { store } = await setup(t);
  const { store: other } = await setup(t);
  const a = [bookA.folder, bookA.filename];
  const position = { page: 9, scale: 1.5, fitMode: 'none', viewMode: 'single', inverted: true, scrollTop: 42 };
  await other.setViewerState(...a, position);
  await store.setRoboMinimized(...a, true);
  assert.equal((await store.getViewerState(...a)).roboMinimized, true);
  assert.equal((await other.getViewerState(...a)).roboMinimized, false);
  assert.equal(await store.getViewerState(bookB.folder, bookB.filename), null);
  assert.equal(await store.getViewerState('Other', bookA.filename), null);
  await store.setViewerState(...a, position);
  assert.deepEqual(await store.getViewerState(...a), { ...position, roboMinimized: true, showIndicators: true });
  await store.setRoboMinimized(...a, false);
  assert.deepEqual(await store.getViewerState(...a), { ...position, roboMinimized: false, showIndicators: true });
});

test('bubbles keep their meta, hide when dismissed and carry the latest rating', { skip }, async (t) => {
  const { pool, robo, feedback, bubble } = await setup(t);
  const saved = await robo.save(bookA, 4, { text: 'Which?', quiz, meta: { level: 2, form: 'spot', clue: 'x', used: ['7'] } });
  assert.deepEqual(saved, { id: saved.id, page: 4, text: 'Which?', quiz, commented: false });
  const plain = await bubble();
  await pool.query(`INSERT INTO book_robo_messages (folder, filename, page, body, quiz) VALUES ('Library', 'a.pdf', 1, 'Old quiz', $1)`, [JSON.stringify(quiz)]);
  const [legacy, ...rest] = await robo.recent(bookA, 10);
  assert.deepEqual(legacy.meta, { level: 1, form: 'case' }, 'a quiz saved before the feature');
  assert.deepEqual(rest.map(row => [row.id, row.meta, row.dismissed]), [[plain.id, {}, false], [saved.id, { level: 2, form: 'spot', clue: 'x', used: ['7'] }, false]]);

  const up = input(saved.id, 'rated', { value: 1, reasons: ['fun'] });
  assert.equal(await feedback.record(bookA, [up, input(saved.id, 'rated', { value: -1, reasons: ['hard'] })]), 2);
  assert.equal(await feedback.record(bookA, [up]), 0, 'a repeated key is stored once');
  assert.equal((await robo.latest(bookA, 10)).find(row => row.id === saved.id).rating, -1);
  await feedback.record(bookA, [input(saved.id, 'rated', { value: 0, reasons: [] })]);
  assert.equal('rating' in (await robo.latest(bookA, 10)).find(row => row.id === saved.id), false, 'a rating taken back');

  assert.equal(await feedback.record(bookA, [input('999999', 'dismissed')]), 0, 'unknown bubble');
  assert.equal(await feedback.record(bookB, [input(plain.id, 'dismissed')]), 0, 'a bubble of another book');
  assert.equal((await robo.latest(bookA, 10)).length, 3);
  const twice = input(plain.id, 'dismissed');
  assert.equal(await feedback.record(bookA, [twice, twice]), 1, 'a key repeated inside one batch');
  assert.deepEqual((await robo.latest(bookA, 10)).map(row => row.id).includes(plain.id), false);
  assert.equal((await robo.recent(bookA, 10)).find(row => row.id === plain.id).dismissed, true);
  await feedback.record(bookA, [input(plain.id, 'restored'), input(plain.id, 'dismissed'), input(plain.id, 'restored')]);
  assert.equal((await robo.latest(bookA, 10)).some(row => row.id === plain.id), true, 'the last one of a batch decides');
  await feedback.record(bookA, [input(plain.id, 'restored'), input(plain.id, 'dismissed')]);
  assert.equal((await robo.recent(bookA, 10)).find(row => row.id === plain.id).dismissed, true);
  await feedback.record(bookA, [twice]);
  assert.equal((await robo.recent(bookA, 10)).find(row => row.id === plain.id).dismissed, true, 'a resent event changes nothing');
});

test('quiz trials list seen or answered quizzes oldest first with the first choice', { skip }, async (t) => {
  const { robo, feedback, bubble } = await setup(t);
  const never = await bubble(bookA, { quiz });
  const skipped = await bubble(bookA, { quiz, meta: { level: 3, form: 'predict', clue: 'k', missed: ['m', null, 'n'] } });
  const answered = await bubble(bookA, { quiz, meta: { retryOf: skipped.id } });
  const other = await bubble(bookB, { quiz });
  await bubble();
  await feedback.record(bookB, [input(other.id, 'seen', { ms: 1 })]);
  await feedback.record(bookA, [
    input(answered.id, 'answered', { choice: 1, attempt: 2 }), input(answered.id, 'answered', { choice: 2, attempt: 1 }),
    input(skipped.id, 'seen', { ms: 900 }), input(answered.id, 'rated', { value: -1, reasons: ['hard'] }),
  ]);
  assert.deepEqual(await feedback.quizTrials(bookA, 10), [
    { id: skipped.id, page: 3, text: 'Bubble', level: 3, form: 'predict', correct: 1, choices: quiz.choices, first: null, retired: true,
      clue: 'k', missed: ['m', null, 'n'], reasons: [] },
    { id: answered.id, page: 3, text: 'Bubble', level: 1, form: 'case', correct: 1, choices: quiz.choices, first: 2, retired: false,
      retryOf: skipped.id, reasons: ['hard'] },
  ]);
  assert.deepEqual((await feedback.quizTrials(bookA, 1)).map(trial => trial.id), [answered.id], 'the limit keeps the newest');
  assert.equal(never.id < skipped.id, true);

  // Too hard and thrown away before `seen` could be sent: the level still has to hear it.
  const hard = await bubble(bookA, { quiz });
  await feedback.record(bookA, [input(hard.id, 'rated', { value: -1, reasons: ['hard'] }), input(hard.id, 'dismissed')]);
  // The bot pressed the first answer, so the reader's second attempt is no first answer.
  const spoiled = await bubble(bookA, { quiz });
  await feedback.record(bookA, [input(spoiled.id, 'answered', { choice: 1, attempt: 2 }), input(spoiled.id, 'seen', { ms: 900 })]);
  assert.deepEqual((await feedback.quizTrials(bookA, 10)).slice(2).map(({ id, first, retired, reasons }) => [id, first, retired, reasons]),
    [[hard.id, null, true, ['hard']]]);
});

test('only what the reader still means wakes a reflection and serves as evidence', { skip }, async (t) => {
  const { feedback, bubble } = await setup(t);
  const [one, two, three] = [await bubble(), await bubble(), await bubble()];
  const rated = (message, value, extra = {}) => input(message.id, 'rated', { value, reasons: [], ...extra });
  await feedback.record(bookA, [rated(one, 1), rated(one, 1, { reasons: ['fun'] }), rated(one, 1, { reasons: ['fun'], note: 'more' }), rated(one, 0),
    input(two.id, 'dismissed'), input(two.id, 'restored')]);
  let status = await feedback.status();
  assert.deepEqual([status.pending, status.urgent], [0, false], 'everything was taken back');
  assert.equal(await feedback.claim('ko'), null);

  await feedback.record(bookA, [rated(three, -1), rated(three, 1), rated(three, 1, { reasons: ['useful'] }), input(two.id, 'dismissed')]);
  assert.equal((await feedback.status()).pending, 2);
  const first = await feedback.claim('ko');
  assert.deepEqual(first.events.map(event => [event.message.id, event.type, event.detail]),
    [[three.id, 'rated', { value: 1, reasons: ['useful'] }], [two.id, 'dismissed', {}]]);
  assert.equal(await feedback.apply(first, []), true);
  assert.equal((await feedback.status()).pending, 0);

  // Once a reflection has read a reaction, taking it back is news.
  await feedback.record(bookA, [rated(three, 0), input(two.id, 'restored')]);
  const second = await feedback.claim('ko');
  assert.deepEqual(second.events.map(event => [event.message.id, event.type, event.fresh]),
    [[three.id, 'rated', true], [two.id, 'restored', true]], 'the reactions they replace are gone');
});

test('a guide counts the bubbles that followed it once each, and a rating outweighs the implicit signals', { skip }, async (t) => {
  const { store, feedback, bubble } = await setup(t);
  await feedback.addGuide(bookA, { do: 'Follow me', when: 'line', scope: 'book' });
  await feedback.addGuide(bookA, { do: 'Everywhere', when: 'all', scope: 'reader' });
  const [mine, wide] = await feedback.guides(bookA);
  assert.deepEqual([mine.scope, mine.by, mine.do, wide.scope, wide.when], ['book', 'reader', 'Follow me', 'reader', 'all']);
  assert.deepEqual((await feedback.guides(bookB)).map(line => line.do), ['Everywhere'], 'another book sees only the reader lines');
  const made = [];
  for (const used of [[mine.id], [wide.id, mine.id], [mine.id], [mine.id], [mine.id], [mine.id]]) made.push(await bubble(bookA, { meta: { used } }));
  const [liked, saved, removed, dislikedButSaved, savedAndRemoved] = made;
  const comment = (message) => store.bookComments.createBookComment(bookA, { id: randomUUID(), body: 'Bubble', roboId: message.id });
  await feedback.record(bookA, [
    input(liked.id, 'rated', { value: -1, reasons: [] }), input(liked.id, 'rated', { value: 1, reasons: [] }),
    input(removed.id, 'dismissed'), input(dislikedButSaved.id, 'rated', { value: -1, reasons: ['tone'] }), input(savedAndRemoved.id, 'dismissed'),
  ]);
  await comment(saved);
  await comment(dislikedButSaved);
  await comment(savedAndRemoved);
  const [counted, both] = await feedback.guides(bookA);
  assert.equal(both.used, 1, 'a bubble may keep two guides');
  assert.deepEqual([counted.used, counted.good, counted.bad], [6, 3, 3]);

  assert.equal(await feedback.updateGuide(mine.id, { do: 'Edited', when: 'quiz' }), true);
  const [edited] = await feedback.guides(bookA);
  assert.deepEqual([edited.used, edited.good, edited.bad], [0, 0, 0], 'a new sentence starts without the old one\'s results');
  assert.equal(await feedback.updateGuide('999999', { do: 'Edited', when: 'quiz' }), false);
  assert.equal(await feedback.removeGuide(wide.id), true);
  assert.equal(await feedback.removeGuide(wide.id), false);
  assert.deepEqual((await feedback.guides(bookA)).map(line => [line.do, line.when]), [['Edited', 'quiz']]);
});

test('saving a bubble as a comment writes one commented event with the mark', { skip }, async (t) => {
  const { pool, store, feedback, bubble } = await setup(t);
  const message = await bubble();
  const id = randomUUID();
  for (let i = 0; i < 2; i++) await store.bookComments.createBookComment(bookA, { id, body: 'Bubble', roboId: message.id });
  await store.bookComments.createBookComment(bookA, { id: randomUUID(), body: 'mine' });
  assert.equal(await store.bookComments.createBookComment(bookB, { id: randomUUID(), body: 'x', roboId: message.id }) !== null, true);
  const { rows } = await pool.query(`SELECT type, event_key, message_id::text, detail FROM book_robo_events`);
  assert.deepEqual(rows, [{ type: 'commented', event_key: 'comment:' + id, message_id: message.id, detail: { comment: id } }]);
  assert.equal((await feedback.status()).pending, 1);
});

test('one reflection at a time across two servers, and a lost claim applies nothing', { skip }, async (t) => {
  const { pool, store, feedback, bubble } = await setup(t);
  const other = await secondServer(t, pool, store);
  assert.deepEqual(await feedback.status(), { pending: 0, urgent: false, reflecting: false, reflectedAt: null, language: null });
  assert.equal(await feedback.claim('ko'), null, 'nothing new');
  assert.equal((await feedback.status()).reflecting, false, 'an empty claim frees the slot');

  const first = await bubble();
  const second = await bubble(bookB, { quiz });
  await feedback.record(bookA, [input(first.id, 'seen', { ms: 5 }), input(first.id, 'revisited')]);
  assert.deepEqual([(await feedback.status()).pending, (await feedback.status()).urgent], [1, false], 'seen does not count');
  await feedback.record(bookB, [input(second.id, 'seen', { ms: 5 }), input(second.id, 'rated', { value: -1, reasons: ['tone'], note: '짧게 말해' })]);
  assert.deepEqual([(await feedback.status()).pending, (await feedback.status()).urgent], [2, true]);

  const claims = await Promise.all([feedback.claim('ko'), other.claim('en'), feedback.claim('ko'), other.claim('en')]);
  const held = claims.filter(Boolean);
  assert.equal(held.length, 1, 'exactly one of the concurrent claims wins');
  const [batch] = held;
  assert.equal((await other.status()).reflecting, true);
  assert.deepEqual(batch.events.map(event => [event.type, event.fresh, event.book.filename, event.message.id]),
    [['revisited', true, 'a.pdf', first.id], ['seen', false, 'b.pdf', second.id], ['rated', true, 'b.pdf', second.id]],
    'the unanswered quiz is context, the plain seen event is left out');
  assert.deepEqual([batch.events[0].title, batch.events[1].message.quiz, batch.events[1].message.meta], ['a', quiz, { level: 1, form: 'case' }]);

  // The first server stalls past the lease; the second takes the slot over.
  await pool.query(`UPDATE book_robo_reflection SET claimed_at = clock_timestamp() - interval '11 minutes'`);
  assert.equal((await feedback.status()).reflecting, false);
  const taken = await other.claim('en');
  assert.equal(taken.events.length, 3);
  const change = { op: 'add', scope: 'reader', book: null, when: 'all', do: 'Short sentences', why: 'note', events: taken.events.map(event => event.id) };
  assert.equal(await feedback.apply(batch, [change]), false, 'the stalled run lost its claim');
  assert.deepEqual([(await feedback.guides(bookA)).length, (await feedback.status()).pending, (await feedback.status()).reflecting], [0, 2, true]);
  await feedback.release(batch.claim);
  assert.equal((await feedback.status()).reflecting, true, 'releasing a lost claim leaves the holder alone');

  assert.equal(await other.apply(taken, [change]), true);
  const done = await feedback.status();
  assert.deepEqual([done.pending, done.urgent, done.reflecting, done.language, typeof done.reflectedAt], [0, false, false, 'en', 'string']);
  const [line] = await feedback.guides(bookA);
  assert.deepEqual([line.scope, line.by, line.do, line.why], ['reader', 'robo', 'Short sentences', 'note']);
  const { rows: [{ events }] } = await pool.query('SELECT events FROM book_robo_guides');
  assert.deepEqual(events, [first.id, second.id, second.id].map((_, i) => taken.events[i].id), 'evidence ids are strings');

  await feedback.record(bookA, [input(first.id, 'dismissed')]);
  const next = await feedback.claim();
  assert.deepEqual(next.events.map(event => [event.type, event.fresh]), [['revisited', false], ['rated', false], ['dismissed', true]]);
  assert.deepEqual(next.guides.map(row => [row.do, row.book, row.events.length]), [['Short sentences', null, 3]]);
  await feedback.release(next.claim);
  const after = await feedback.status();
  assert.deepEqual([after.pending, after.reflecting, after.language], [1, false, 'en'], 'a release keeps the events fresh');
});

test('apply keeps the caps, leaves reader lines alone and only widens a line', { skip }, async (t) => {
  const { pool, feedback, bubble } = await setup(t);
  const message = await bubble();
  const claim = async () => {
    await feedback.record(bookA, [input(message.id, 'revisited')]);
    return feedback.claim('ko');
  };
  const add = (text, book = bookA) => ({ op: 'add', scope: book ? 'book' : 'reader', book, when: 'line', do: text, why: '', events: [] });
  const lines = async (book = bookA) => (await feedback.guides(book)).map(line => line.do);

  await feedback.addGuide(bookA, { do: 'Reader line', when: 'line', scope: 'book' });
  const [mine] = await feedback.guides(bookA);
  assert.equal(await feedback.apply(await claim(), [
    ...[1, 2, 3, 4, 5, 6, 7].map(n => add('Book ' + n)), add('Book 1'), ...[...Array(12).keys()].map(n => add('Reader ' + n, null)),
    { op: 'revise', id: mine.id, scope: 'book', book: bookA, do: 'Robot rewrote it', why: '', events: [] },
    { op: 'remove', id: mine.id, why: '', events: [] },
    add('Gone book', { folder: 'Library', filename: 'missing.pdf' }),
  ]), true);
  assert.deepEqual(await lines(), ['Reader line', 'Book 1', 'Book 2', 'Book 3', 'Book 4', 'Book 5', ...[...Array(10).keys()].map(n => 'Reader ' + n)]);
  assert.deepEqual(await lines(bookB), [...Array(10).keys()].map(n => 'Reader ' + n));

  // The reader's own line replaces the robot's oldest one; a card of reader lines only is full.
  await feedback.addGuide(bookA, { do: 'Second reader line', when: 'quiz', scope: 'book' });
  assert.deepEqual((await lines()).slice(0, 6), ['Reader line', 'Book 2', 'Book 3', 'Book 4', 'Book 5', 'Second reader line']);
  for (const line of (await feedback.guides(bookA)).filter(line => line.scope === 'book' && line.by === 'robo')) {
    await feedback.updateGuide(line.id, { do: line.do, when: 'line' });
  }
  await assert.rejects(feedback.addGuide(bookA, { do: 'One too many', when: 'line', scope: 'book' }), { code: 'ROBO_GUIDE_LIMIT' });
  await feedback.addGuide({ folder: 'Library', filename: 'missing.pdf' }, { do: 'No such book', when: 'line', scope: 'book' });
  assert.equal((await pool.query(`SELECT 1 FROM book_robo_guides WHERE instruction = 'No such book'`)).rowCount, 0);

  // A line the reader deleted does not come back, and the next claim lists it as banned.
  const book2 = (await feedback.guides(bookA)).find(line => line.do === 'Book 2');
  await feedback.removeGuide(book2.id);
  const wide = (await feedback.guides(bookA)).find(line => line.do === 'Reader 0');
  await feedback.removeGuide(wide.id);
  const batch = await claim();
  assert.deepEqual(batch.banned.sort(), ['Book 2', 'Reader 0']);
  assert.equal(batch.guides.length, 5 + 9);
  const bookLine = (await feedback.guides(bookB)).length;
  await feedback.addGuide(bookB, { do: 'B line', when: 'line', scope: 'book' });
  await pool.query(`UPDATE book_robo_guides SET author = 'robo' WHERE instruction = 'B line'`);
  const moving = (await feedback.guides(bookB)).find(line => line.do === 'B line');
  assert.equal(await feedback.apply(batch, [add('Book 2'), add('Reader 0', null),
    { op: 'revise', id: moving.id, scope: 'reader', book: null, do: 'B line, wider', why: 'two books', events: ['1', '2'] }]), true);
  assert.equal((await lines()).includes('Book 2'), false);
  assert.equal((await lines()).includes('Reader 0'), false);
  const widened = (await feedback.guides(bookA)).find(line => line.do === 'B line, wider');
  assert.deepEqual([widened.scope, widened.why, bookLine], ['reader', 'two books', 9]);
  assert.equal(await feedback.apply(await claim(), [{ op: 'revise', id: widened.id, scope: 'book', book: bookB, do: 'Narrow?', why: '', events: [] },
    { op: 'remove', id: (await feedback.guides(bookA)).find(line => line.do === 'Reader 1').id, why: 'contradicted', events: [] }]), true);
  assert.equal((await feedback.guides(bookA)).find(line => line.id === widened.id).scope, 'reader', 'never narrowed');
  assert.equal((await lines()).includes('Reader 1'), false);
  assert.deepEqual((await claim()).banned.sort(), ['Book 2', 'Reader 0'], 'a line the robot removed is not banned');
});

test('reader comments and Bot questions are imported once, recent ones only', { skip }, async (t) => {
  const { pool, feedback, bubble } = await setup(t);
  const message = await bubble();
  await feedback.record(bookA, [input(message.id, 'seen', { ms: 1 })]);
  const at = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  const signals = [
    { key: 'noted:1', type: 'noted', text: ' ' + 'x'.repeat(400), at: at(1) }, { key: 'noted:old', type: 'noted', text: 'old', at: at(20) },
    { key: 'noted:blank', type: 'noted', text: '  ', at: at(1) },
    ...[...Array(25).keys()].map(n => ({ key: 'asked:' + n, type: 'asked', text: 'q' + n, at: at(n / 10) })),
  ];
  await feedback.importSignals(bookA, signals);
  await feedback.importSignals(bookA, signals);
  await feedback.importSignals({ folder: 'Library', filename: 'missing.pdf' }, [{ key: 'noted:2', type: 'noted', text: 'x', at: at(1) }]);
  const { rows } = await pool.query(`SELECT event_key, type, detail->>'text' AS text, message_id FROM book_robo_events WHERE type <> 'seen' ORDER BY id`);
  assert.equal(rows.length, 21);
  assert.deepEqual(rows.filter(row => row.type === 'noted').map(row => [row.event_key, row.text.length, row.message_id]), [['noted:1', 300, null]]);
  assert.deepEqual(rows.filter(row => row.type === 'asked').map(row => row.event_key).sort(),
    [...Array(20).keys()].map(n => 'asked:' + n).sort(), 'the latest twenty');
  assert.equal((await feedback.status()).pending, 21);
  const batch = await feedback.claim('ko');
  assert.equal(batch.events.every(event => event.message === null && event.book.filename === 'a.pdf'), true);
});

test('events and guides follow a renamed book and leave with a deleted one', { skip }, async (t) => {
  const { pool, feedback, bubble } = await setup(t);
  const message = await bubble();
  const elsewhere = await bubble(bookB);
  await feedback.record(bookA, [input(message.id, 'revisited')]);
  await feedback.record(bookB, [input(elsewhere.id, 'revisited')]);
  await feedback.addGuide(bookA, { do: 'Book line', when: 'line', scope: 'book' });
  await feedback.addGuide(bookA, { do: 'Reader line', when: 'line', scope: 'reader' });
  await pool.query(`UPDATE books SET folder = 'Moved', filename = 'c.pdf' WHERE (folder, filename) = ('Library', 'a.pdf')`);
  const moved = { folder: 'Moved', filename: 'c.pdf' };
  assert.deepEqual((await feedback.guides(moved)).map(line => line.do), ['Book line', 'Reader line']);
  assert.equal(await feedback.record(moved, [input(message.id, 'dismissed')]), 1);
  const batch = await feedback.claim('ko');
  assert.deepEqual(batch.events.map(event => event.book.filename), ['c.pdf', 'b.pdf', 'c.pdf']);
  await feedback.release(batch.claim);

  await pool.query(`DELETE FROM books WHERE (folder, filename) = ('Moved', 'c.pdf')`);
  assert.deepEqual((await pool.query('SELECT filename FROM book_robo_events')).rows, [{ filename: 'b.pdf' }]);
  assert.deepEqual((await pool.query('SELECT instruction FROM book_robo_guides')).rows, [{ instruction: 'Reader line' }]);
  assert.equal((await feedback.status()).pending, 1);
});

test('a rated lesson teaches that kind in this book and only a verified use earns credit', { skip }, async t => {
  const { feedback, robo, bubble } = await setup(t);
  const original = await bubble(bookA, { meta: { lesson: 'concept', clue: '계절의 영향' } });
  assert.equal(original.lesson, 'concept');
  await feedback.record(bookA, [input(original.id, 'rated', { value: -1, reasons: ['hard'], note: '쉬운 말로 풀이' })]);
  const batch = await feedback.claim('ko');
  const events = reflectionInput(batch, 'ko').events;
  assert.equal(events[0].kind, 'concept');
  const { changes } = validateGuideOps([{ op: 'add', when: 'line', do: '용어를 일상어로 풀어 써', events: [events[0].id] }], batch);
  assert.equal(await feedback.apply(batch, changes), true);
  const guides = await feedback.guides(bookA);
  const [g] = guides;
  assert.equal(g.when, 'concept');
  assert.deepEqual(await feedback.guides(bookB), []);
  const used = ['c' + g.id];
  const next = await draftLesson({ page: 3, language: 'ko' }, '계절의 영향은 같은 달끼리 비교하면 줄어든다.', [], 'concept', guides,
    async (_, data) => {
      assert.equal(data.guides[0].id, used[0]);
      return JSON.stringify(data.draft ? { accept: true, used } :
        { source: 1, term: '계절의 영향', meaning: '계절의 영향은 여름인지 겨울인지에 따라 매출이 달라지는 걸 말해요.', application: '그래서 같은 달끼리 비교해요.', used });
    });
  const saved = await bubble(bookA, next);
  assert.equal((await robo.latest(bookA, 1))[0].lesson, 'concept');
  await feedback.record(bookA, [input(saved.id, 'rated', { value: 1, reasons: ['useful'] })]);
  const [counted] = await feedback.guides(bookA);
  assert.deepEqual([counted.used, counted.good, counted.bad], [1, 1, 0]);
  assert.deepEqual(reflectionInput(await feedback.claim('ko'), 'ko').events.at(-1).used, used);
});
