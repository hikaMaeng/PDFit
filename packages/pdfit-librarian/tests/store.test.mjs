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
    assert.equal(JSON.stringify(inputs[3].slice(0, inputs[2].length)), JSON.stringify(inputs[2]));
    assert.equal(JSON.stringify(inputs[2].slice(0, inputs[1].length)), JSON.stringify(inputs[1]));
    assert.doesNotMatch(inputs[3].at(-1).content, /Library summary/);
    for (let attempt = 0; attempt < 100 && librarian.hasActiveRuns(); attempt++) await delay(20);
    const sessionId = step.session.id;
    const interrupted = randomUUID();
    await send('/turns', { sessionId, turnId: interrupted, question: 'list', context });
    for (let i = 0; i < 100 && inputs.length < 5; i++) await delay(20);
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
