import { LibrarianStore } from '../dist/server/store.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import express from 'express';
import { setTimeout as delay } from 'node:timers/promises';
import { createLibrarianRouter } from '../dist/server/index.js';

const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });

test('a librarian turn waits for the browser, records a refusal once and finishes the conversation', { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async () => {
  const connectionString = process.env.PDFIT_TEST_DATABASE_URL;
  const schema = `librarian_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  const inputs = [];
  const bulk = { operation: 'delete', books: [{ folder: 'F', filename: 'a.pdf' }, { folder: 'F', filename: 'b.pdf' }] };
  const script = [
    { content: '', toolCalls: [call('one', 'pdfit_library__bulk_change', bulk)] },
    { content: '', toolCalls: [call('two', 'pdfit_library__bulk_change', bulk)] },
    { content: '삭제하지 않았습니다.', toolCalls: [] },
    { content: '두 번째 답변', toolCalls: [] },
    { content: '', toolCalls: [call('pending', 'pdfit_library__list_folders', {})] },
    { content: '', toolCalls: ['a', 'b'].map(id => call(id, 'book_evidence', { folder: 'F', filename: id + '.pdf', question: 'test' })) },
    { content: 'done', toolCalls: [] },
  ];
  const main = { endpointKey: 'model', relaySession: 'main' };
  const evidence = { endpointKey: 'model', relaySession: 'extract' };
  const extractions = [];
  const librarian = createLibrarianRouter({ pool,
    catalog: { pages: async () => [{ page: 1, text: 'sample text' }], summary: async () => ({ books: 2, untagged: 0, tags: 0, folders: [{ name: 'F', books: 2 }], tagFolders: [] }) },
    complete: async (messages, tools, signal, progress, routing) => {
      if (!tools.length) {
        extractions.push(routing);
        return { content: '{"evidence":[]}', toolCalls: [], routing: evidence };
      }
      assert.deepEqual(routing, inputs.length ? main : undefined);
      inputs.push(structuredClone(messages));
      return { ...script.shift(), routing: main };
    } });
  const app = express();
  app.use(express.json());
  app.use(librarian.router);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = async (path, body) => {
    const response = await fetch(base + path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, data: response.status === 204 ? null : await response.json().catch(() => null) };
  };
  try {
    const tabId = randomUUID(), turnId = randomUUID(), consumerId = randomUUID();
    const context = { tabId, surface: 'library', location: '/' };
    assert.equal((await send('/turns', { turnId, question: '두 권 지워', context })).status, 202);
    let step;
    for (let attempt = 0; attempt < 100 && !step?.command; attempt++) {
      await delay(20);
      step = (await send(`/turns/${turnId}/next`, { tabId, consumerId, context })).data;
    }
    assert.equal(step.command.action, 'library.bulk_change');
    // A reload keeps the tab: the running conversation is listed and an unstarted command is offered again.
    assert.equal((await send('/sessions')).data.running, step.session.id);
    const again = (await send(`/turns/${turnId}/next`, { tabId, consumerId: randomUUID(), context })).data;
    assert.equal(again.command.id, step.command.id);
    const other = (await send(`/turns/${turnId}/next`, { tabId: randomUUID() })).data;
    assert.equal(other.connection, 'observer');
    assert.equal(other.command, undefined);
    const claimed = (await send(`/turns/${turnId}/next`, { tabId, consumerId, context })).data;
    await send(`/turns/${turnId}/begin`, { tabId, consumerId, commandId: claimed.command.id });
    const receipt = { context, consumerId, receipt: { commandId: claimed.command.id, status: 'failed', declined: true, message: '사용자가 승인하지 않았습니다.' } };
    assert.equal((await send(`/turns/${turnId}/receipt`, receipt)).status, 202);
    assert.equal((await send(`/turns/${turnId}/receipt`, receipt)).status, 202);
    let turn;
    for (let attempt = 0; attempt < 100 && turn?.status !== 'complete'; attempt++) {
      await delay(20);
      turn = (await send(`/sessions/${step.session.id}`)).data.session.turns[0];
    }
    assert.equal(turn.status, 'complete');
    assert.equal(turn.answer, '삭제하지 않았습니다.');
    // The model asked for the refused change again and got no command for it.
    assert.deepEqual(turn.steps.map(item => item.status), ['failed', 'failed']);
    assert.match(turn.steps[1].message, /declined/);
    assert.match(inputs[0].at(-1).content, /Library summary when this conversation started/);
    assert.equal((await send('/sessions')).data.running, undefined);
    // The next turn continues the same messages, so the model's prefix cache still applies.
    const second = randomUUID();
    await send('/turns', { sessionId: step.session.id, turnId: second, question: '알겠어', context });
    for (let attempt = 0; attempt < 100 && inputs.length < 4; attempt++) await delay(20);
    assert.match(inputs[3].at(-1).content, /PDFit context unchanged/);
    assert.ok(inputs[3].every(m => !('contextRange' in m)));
    assert.equal(JSON.stringify(inputs[3].slice(0, inputs[2].length)), JSON.stringify(inputs[2]));
    assert.equal(JSON.stringify(inputs[2].slice(0, inputs[1].length)), JSON.stringify(inputs[1]));
    assert.doesNotMatch(inputs[3].at(-1).content, /Library summary/);
    for (let attempt = 0; attempt < 100 && librarian.hasActiveRuns(); attempt++) await delay(20);
    const sessionId = step.session.id;
    const interrupted = randomUUID();
    await send('/turns', { sessionId, turnId: interrupted, question: 'list', context: { ...context, location: '/different' } });
    for (let i = 0; i < 100 && inputs.length < 5; i++) await delay(20);
    assert.match(inputs[4].at(-1).content, /different/);
    assert.ok(!inputs[4].at(-1).content.includes(tabId));
    assert.equal((await send(`/turns/${interrupted}/cancel`, { tabId, sessionId })).status, 200);
    await send('/turns', { sessionId, turnId: randomUUID(), question: 'compare', context });
    for (let i = 0; i < 100 && librarian.hasActiveRuns(); i++) await delay(20);
    assert.equal(inputs.length, 7);
    assert.equal(JSON.stringify(inputs[5].slice(0, inputs[4].length)), JSON.stringify(inputs[4]));
    assert.match(inputs[5].at(-2).content, /cancelled/);
    assert.deepEqual(extractions, [undefined, evidence]);
    const final = (await send(`/sessions/${sessionId}`)).data.session.turns.at(-1);
    assert.equal(final.status, 'complete');
    assert.deepEqual(final.rounds.map(r => r.number), [1, 2, 3, 4]);
    const tables = await admin.query('SELECT table_name FROM information_schema.tables WHERE table_schema=$1 ORDER BY 1', [schema]);
    assert.deepEqual(tables.rows.map(row => row.table_name), ['pdfit_librarian_assets', 'pdfit_librarian_sessions', 'pdfit_librarian_turns']);
  } finally {
    server.close();
    server.closeAllConnections();
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});

test('librarian leases expire by DB time and late comment evidence never restarts a run',
  { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async t => {
    const connectionString = process.env.PDFIT_TEST_DATABASE_URL;
    const schema = 'lease_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Pool({ connectionString });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    });
    await pool.query('CREATE TABLE library_comments(id uuid PRIMARY KEY,folder text,filename text,body text)');
    const a = new LibrarianStore(pool);
    await a.list();
    {
      const id = randomUUID();
      const images = [{ name: 'shot.png', mimeType: 'image/png', base64: 'AQID' }];
      const uploads = [{ name: 'reader.pdf', size: 123 }];
      const attached = await a.start({ turnId: id, images, uploads }, {
        context: { tabId: randomUUID() }, messages: [], modelRounds: 0, pendingImages: [],
        turn: { id, question: 'attachment', answer: '', status: 'running', steps: [], artifacts: [] },
      });
      const before = (await a.session(attached.sessionId)).turns[0];
      attached.state.turn.status = 'complete';
      assert.equal(await a.save(attached, 'finished'), true);
      const saved = (await a.session(attached.sessionId)).turns[0];
      assert.deepEqual(saved.images, before.images);
      assert.deepEqual(saved.uploads, uploads);
      assert.deepEqual(saved.images, [{ name: 'shot.png', id: saved.images[0].id }]);
      assert.deepEqual(await a.asset(saved.images[0].id), { mimeType: 'image/png', bytes: Buffer.from([1, 2, 3]) });
    }
    const b = new LibrarianStore(pool);
    const book = { folder: 'Books', filename: 'example.pdf' };
    const tabId = randomUUID(), consumerId = randomUUID();
    async function start() {
      const id = randomUUID();
      return a.start({ turnId: id }, {
        context: { tabId, book }, owner: 'A', messages: [], modelRounds: 1, pendingImages: [],
        turn: { id, question: 'comment', answer: '', status: 'running', steps: [] },
      });
    }
    const age = id => pool.query("UPDATE pdfit_librarian_turns SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [id]);
    const interrupted = await start();
    interrupted.state.messages.push({ role: 'user', content: 'test' });
    interrupted.state.sent = { count: 1, hash: 'fixture' };
    assert.equal(await a.save(interrupted, 'processing'), true);
    await a.cancel(interrupted.state.turn.id, tabId, undefined, '받은 부분');
    await b.cancel(interrupted.state.turn.id, tabId, undefined, 'duplicate');
    assert.deepEqual((await b.run(interrupted.state.turn.id)).state.messages, [
      { role: 'user', content: 'test' }, { role: 'assistant', content: '받은 부분' },
    ]);
    const first = await start(), id = first.state.turn.id;
    await b.expire('B');
    assert.equal((await b.run(id)).phase, 'processing');
    assert.equal(await a.renewProcessing(id, first.lease), true);
    await age(id);
    assert.equal(await a.renewProcessing(id, first.lease), false);
    assert.equal(await a.save(first, 'finished'), false);
    assert.equal((await b.session(first.sessionId)).turns[0].status, 'running');
    await a.expire('A');
    assert.equal((await b.run(id)).state.turn.status, 'incomplete');

    for (const order of ['receipt-first', 'timer-first', 'cancel-first']) {
      const run = await start(), turnId = run.state.turn.id, commandId = randomUUID();
      const command = { id: commandId, action: 'comments.create', kind: 'change', args: { body: 'test', referenceBook: book } };
      run.state.turn.steps.push({ id: commandId, action: command.action, status: 'running' });
      run.state.pending = { command, delivered: false };
      assert.equal(await a.save(run, 'waiting'), true);
      await b.claimCommand(turnId, tabId, undefined, consumerId);
      await b.beginCommand(turnId, tabId, commandId, consumerId);
      if (order === 'cancel-first') await b.cancel(turnId, tabId);
      else await age(turnId);
      if (order === 'timer-first') await b.expire('B');
      await pool.query('INSERT INTO library_comments VALUES($1,$2,$3,$4)', [commandId, book.folder, book.filename, 'test']);
      const result = await a.acceptReceipt(turnId, () => assert.fail('late action replayed'),
        { consumerId, tabId, commandId, digest: 'test', owner: 'A' });
      assert.equal(result.replayed, true);
      assert.equal(result.phase, 'finished');
      const { turn } = (await b.run(turnId)).state;
      assert.equal(turn.status, order === 'cancel-first' ? 'cancelled' : 'incomplete');
      assert.equal(turn.steps[0].status, 'done');
      assert.match(turn.answer, /이미 저장/);
    }
  });
