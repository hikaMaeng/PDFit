import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import express from 'express';
import { setTimeout as delay } from 'node:timers/promises';
import { Bot2Store } from '../dist/server/store.js';
import { createBot2Router } from '../dist/server/index.js';

test('Bot2 persists one run per conversation, records a receipt once, and isolates account data', { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async () => {
  const connectionString = process.env.PDFIT_TEST_DATABASE_URL;
  const suffix = randomUUID().replaceAll('-', '');
  const schemas = [`bot2_a_${suffix}`, `bot2_b_${suffix}`];
  const admin = new pg.Pool({ connectionString });
  const pools = [];
  try {
    for (const schema of schemas) {
      await admin.query(`CREATE SCHEMA ${schema}`);
      pools.push(new pg.Pool({ connectionString, options: `-c search_path=${schema}` }));
    }
    const [a, b] = pools.map(pool => new Bot2Store(pool));
    const tabId = randomUUID();
    const turnId = randomUUID();
    const context = { tabId, surface: 'viewer', book: { folder: 'fixture', filename: 'book.pdf' }, revision: 'r1' };
    const input = { turnId, context, question: 'Read the visible outline' };
    const state = { turn: { id: turnId, question: input.question, answer: '', status: 'running', steps: [], artifacts: [] },
      context, messages: [], calls: [], modelRounds: 0, historyCount: 0, pendingImages: [], pendingJobs: [], attemptKeys: {}, recoveredSteps: [] };
    const run = await a.start(input, state);
    const commandId = randomUUID();
    state.turn.steps.push({ id: commandId, action: 'viewer.outline', label: 'Outline', status: 'running' });
    state.pending = { command: { id: commandId, action: 'viewer.outline', kind: 'read', label: 'Outline', args: {} }, toolCallId: 'call', issuedAt: Date.now(), delivered: false };
    assert.equal(await a.save(run, 'waiting'), true);
    assert.equal((await a.session(run.sessionId)).turns[0].status, 'running');
    assert.deepEqual(await b.list(), []);
    assert.equal(await b.session(run.sessionId), null);
    await assert.rejects(() => a.acceptReceipt(turnId, () => assert.fail('unclaimed receipt accepted')));
    await assert.rejects(() => a.claimCommand(turnId, randomUUID()));
    const claim = await a.claimCommand(turnId, tabId);
    assert.equal(claim.command.id, commandId);
    assert.equal((await a.claimCommand(turnId, tabId)).command, undefined, 'a claimed command cannot be sent again');
    const resumed = await a.acceptReceipt(turnId, current => {
      assert.equal(current.state.pending.command.id, commandId);
      current.state.pending = undefined;
      current.state.turn.steps[0].status = 'done';
    });
    await assert.rejects(() => a.acceptReceipt(turnId, () => assert.fail('receipt replayed')));
    resumed.state.turn.answer = 'Heading verified';
    resumed.state.turn.status = 'complete';
    const assetId = randomUUID();
    const bytes = Buffer.from('generated media');
    assert.equal(await a.save(resumed, 'finished', [{ id: assetId, mimeType: 'audio/mpeg', bytes }]), true);
    assert.deepEqual(await a.asset(assetId), { mimeType: 'audio/mpeg', bytes });
    assert.equal(await b.asset(assetId), null);
    assert.equal((await a.session(run.sessionId)).turns[0].answer, 'Heading verified');
  } finally {
    await Promise.all(pools.map(pool => pool.end()));
    for (const schema of schemas) await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
});

test('a pending model round releases the HTTP response and a later poll claims each command once', { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async () => {
  const connectionString = process.env.PDFIT_TEST_DATABASE_URL;
  const schema = `bot2_async_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString });
  let pool;
  let server;
  const gate = Promise.withResolvers();
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
    let rounds = 0;
    const app = express();
    app.use(express.json());
    app.use('/api/bot2', createBot2Router({ pool, async complete(messages) {
      if (++rounds === 1) {
        await gate.promise;
        return { content: '', toolCalls: [{ id: 'outline-call', type: 'function', function: { name: 'execute_action', arguments: JSON.stringify({ action: 'viewer.outline', args: {} }) } }] };
      }
      assert.equal(messages.at(-1).tool_call_id, 'outline-call');
      return { content: 'Outline read.', toolCalls: [] };
    } }).router);
    server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    const base = `http://127.0.0.1:${server.address().port}/api/bot2`;
    const tabId = randomUUID();
    const turnId = randomUUID();
    const context = { tabId, surface: 'viewer', book: { folder: 'fixture', filename: 'manual.pdf' }, revision: 'one' };
    const post = async (path, body) => {
      const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
      return { status: response.status, step: await response.json() };
    };
    const initial = await post('/turns', { turnId, question: 'Read the outline', context });
    assert.equal(initial.status, 202);
    assert.equal(initial.step.session.turns[0].status, 'running');
    assert.equal((await post(`/turns/${turnId}/next`, { tabId })).step.command, undefined);
    gate.resolve();
    let command;
    for (let attempt = 0; attempt < 100 && !command; attempt++) {
      command = (await post(`/turns/${turnId}/next`, { tabId })).step.command;
      if (!command) await delay(20);
    }
    assert.equal(command?.action, 'viewer.outline');
    assert.equal((await post(`/turns/${turnId}/next`, { tabId })).step.command, undefined);
    assert.equal((await post(`/turns/${turnId}/receipt`, { context, receipt: { commandId: command.id, status: 'done', data: ['chapter'] } })).status, 202);
    let turn;
    for (let attempt = 0; attempt < 100; attempt++) {
      turn = (await post(`/turns/${turnId}/next`, { tabId })).step.session.turns[0];
      if (turn.status !== 'running') break;
      await delay(20);
    }
    assert.equal(turn.status, 'complete');
    assert.equal(turn.answer, 'Outline read.');
  } finally {
    gate.resolve();
    if (server) await new Promise(resolve => server.close(resolve));
    await pool?.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
});
