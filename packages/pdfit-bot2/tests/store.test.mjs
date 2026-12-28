import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import express from 'express';
import { setTimeout as delay } from 'node:timers/promises';
import { Bot2Store } from '../dist/server/store.js';
import { createBot2Router } from '../dist/server/index.js';
import { PostgresMetadataStore } from '../../pdfit/dist/server/postgres/index.js';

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

    const orphanId = randomUUID();
    const orphan = await a.start({ ...input, turnId: orphanId }, { ...state, owner: 'old-router', pending: undefined,
      turn: { id: orphanId, question: 'interrupted', answer: '', status: 'running', steps: [], artifacts: [] } });
    await a.expire('new-router');
    assert.equal((await a.session(orphan.sessionId)).turns[0].status, 'incomplete', 'a processing lease from a dead router cannot block the next question');
    const metadata = new PostgresMetadataStore(pools[0], '.');
    await metadata.ensureSchema();
    await metadata.syncBooks([{ folder: 'fixture', filename: 'book.pdf', size: 100, modified_at: '2026-12-23T00:00:00.000Z' }]);
    const original = [{ key: '0', title: 'Chapter', depth: 0, page: null }];
    const linked = [{ ...original[0], page: 5 }];
    assert.equal(await metadata.initializeBookOutline('fixture', 'book.pdf', original), true);
    assert.equal(await metadata.compareBookOutline('fixture', 'book.pdf', original, linked), true);
    assert.equal(await metadata.compareBookOutline('fixture', 'book.pdf', original, [{ ...original[0], page: 6 }]), false);
    assert.deepEqual(await metadata.getBookOutline('fixture', 'book.pdf'), linked, 'a conditional save cannot overwrite a changed outline');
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
    const prompts = [];
    const toolsets = [];
    let rounds = 0;
    const app = express();
    app.use(express.json());
    const routing = { endpointKey: 'fixture-endpoint', relaySession: 'apibond-test-session' };
    app.use('/api/bot2', createBot2Router({ pool, async complete(messages, tools, _signal, _progress, previousRouting) {
      prompts.push(structuredClone(messages));
      toolsets.push(structuredClone(tools));
      if (++rounds === 1) {
        await gate.promise;
        return { content: '', toolCalls: [
          { id: 'outline-call', type: 'function', function: { name: 'pdfit_viewer__outline', arguments: JSON.stringify({ limit: 5 }) } },
          { id: 'state-call', type: 'function', function: { name: 'pdfit_viewer__state', arguments: '{}' } },
        ], routing, metrics: { promptTokens: 100, cachedTokens: 0, affinity: false } };
      }
      assert.deepEqual(previousRouting, routing, 'relay-issued routing session is retained within and across user turns');
      if (rounds === 2) {
        assert.equal(messages.at(-2).tool_call_id, 'outline-call');
        assert.equal(JSON.parse(messages.at(-2).content).data.total, 213);
        assert.equal(JSON.parse(messages.at(-2).content).data.entries.length, 5);
        assert.equal(messages.at(-1).tool_call_id, 'state-call');
        assert.deepEqual(messages.slice(0, prompts[0].length), prompts[0]);
      }
      if (rounds === 7) return { content: '', routing, toolCalls: [
        { id: 'pending', type: 'function', function: { name: 'pdfit_viewer__state', arguments: '{}' } },
      ] };
      if (rounds === 4) return { content: '', routing, toolCalls: [{ id: 'align-call', type: 'function', function: { name: 'pdfit_outline__align', arguments: '{}' } }] };
      if (rounds === 5) {
        assert.equal(messages.at(-1).tool_call_id, 'align-call');
        assert.equal(JSON.parse(messages.at(-1).content).data.unresolved, 0);
      }
      return { content: 'Outline read.', toolCalls: [], routing, metrics: { promptTokens: 200, cachedTokens: 100, affinity: true } };
    } }).router);
    server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    const base = `http://127.0.0.1:${server.address().port}/api/bot2`;
    const tabId = randomUUID();
    const consumerId = randomUUID();
    const turnId = randomUUID();
    const context = { tabId, surface: 'viewer', book: { folder: 'fixture', filename: 'manual.pdf' }, revision: 'one' };
    const post = async (path, body) => {
      const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
      return { status: response.status, step: response.status === 204 ? null : await response.json() };
    };
    const initial = await post('/turns', { turnId, question: 'Read the outline', context });
    assert.equal(initial.status, 202);
    assert.equal(initial.step.session.turns[0].status, 'running');
    assert.equal((await post(`/turns/${turnId}/next`, { tabId, consumerId })).step.command, undefined);
    const otherTab = await post(`/turns/${turnId}/next`, { tabId: randomUUID(), consumerId: randomUUID() });
    assert.equal(otherTab.step.connection, 'observer');
    gate.resolve();
    let command;
    for (let attempt = 0; attempt < 100 && !command; attempt++) {
      command = (await post(`/turns/${turnId}/next`, { tabId, consumerId })).step.command;
      if (!command) await delay(20);
    }
    assert.equal(command?.action, 'viewer.outline');
    assert.equal((await post(`/turns/${turnId}/next`, { tabId, consumerId })).step.command.id, command.id, 'lost delivery can recover before execution begins');
    const begin = { tabId, consumerId, commandId: command.id };
    assert.equal((await post(`/turns/${turnId}/begin`, begin)).status, 204);
    assert.equal((await post(`/turns/${turnId}/begin`, begin)).status, 204);
    assert.equal((await post(`/turns/${turnId}/next`, { tabId, consumerId })).step.command, undefined, 'started command must never be delivered again');
    const receipt = { context, consumerId, receipt: { commandId: command.id, status: 'done', data: { status: 'ok', entries: Array.from({ length: 213 }, (_, i) => ({ title: `chapter ${i}`, page: null, depth: 0, key: String(i) })) } } };
    assert.equal((await post(`/turns/${turnId}/receipt`, receipt)).status, 202);
    assert.equal((await post(`/turns/${turnId}/receipt`, receipt)).status, 202, 'lost receipt reply can be retried without launching another worker');
    assert.equal((await post(`/turns/${turnId}/receipt`, { ...receipt, receipt: { ...receipt.receipt, status: 'unknown' } })).status, 409);
    let stateCommand;
    for (let attempt = 0; attempt < 100 && !stateCommand; attempt++) {
      stateCommand = (await post(`/turns/${turnId}/next`, { tabId, consumerId })).step.command;
      if (!stateCommand) await delay(20);
    }
    assert.equal(stateCommand.action, 'viewer.state');
    assert.equal((await post(`/turns/${turnId}/begin`, { tabId, consumerId, commandId: stateCommand.id })).status, 204);
    assert.equal((await post(`/turns/${turnId}/receipt`, { context, consumerId, receipt: { commandId: stateCommand.id, status: 'done', data: { page: 21, pageCount: 380 } } })).status, 202);
    let turn;
    for (let attempt = 0; attempt < 100; attempt++) {
      turn = (await post(`/turns/${turnId}/next`, { tabId, consumerId })).step.session.turns[0];
      if (turn.status !== 'running') break;
      await delay(20);
    }
    assert.equal(turn.status, 'complete');
    assert.equal(turn.answer, 'Outline read.');
    assert.equal(rounds, 2, 'outline and state complete in one tool batch and one final response');
    assert.deepEqual(toolsets[0], toolsets[1]);
    assert.equal(turn.rounds[1].cachedTokens, 100);
    assert.ok(turn.rounds[1].sharedPrefixCharacters > 0);
    const followupId = randomUUID();
    await post('/turns', { sessionId: initial.step.session.id, turnId: followupId, question: 'Thanks', context });
    for (let attempt = 0; attempt < 100 && rounds < 3; attempt++) await delay(20);
    assert.equal(rounds, 3);
    assert.equal(JSON.stringify(prompts[2].slice(0, prompts[1].length)), JSON.stringify(prompts[1]), 'completed conversation retains the actual prior model prefix');
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await post(`/turns/${followupId}/next`, { tabId, consumerId });
      if (result.step.session.turns.at(-1).status !== 'running') break;
      await delay(20);
    }
    const alignId = randomUUID();
    await post('/turns', { sessionId: initial.step.session.id, turnId: alignId, question: 'Align outline', context });
    const nextCommand = async () => {
      for (let attempt = 0; attempt < 450; attempt++) {
        const { step } = await post(`/turns/${alignId}/next`, { tabId, consumerId });
        if (step.command) return step.command;
        await delay(20);
      }
      assert.fail('Expected deferred outline command not delivered');
    };
    const emit = async (command, status, data) => {
      assert.equal((await post(`/turns/${alignId}/begin`, { tabId, consumerId, commandId: command.id })).status, 204);
      assert.equal((await post(`/turns/${alignId}/receipt`, { context, consumerId, receipt: { commandId: command.id, status, data } })).status, 202);
    };
    const align = await nextCommand();
    assert.equal(align.action, 'outline.align');
    await emit(align, 'pending', { matched: 10, unresolved: 203, outlineVersion: 'a'.repeat(64), job: { id: 'scan-a', status: 'running' }, resumeAction: 'outline.align' });
    assert.equal(rounds, 4);
    const scanStatus = await nextCommand();
    assert.equal(scanStatus.action, 'ocr.status');
    await emit(scanStatus, 'done', { job: { id: 'scan-a', status: 'completed' } });
    const resume = await nextCommand();
    assert.equal(resume.action, 'outline.align');
    assert.equal(resume.args.scanMissing, false);
    assert.equal(resume.args.expectedOutline, 'a'.repeat(64));
    assert.equal(rounds, 4, 'OCR wait and continuation do not invoke the model');
    await emit(resume, 'done', { matched: 203, unresolved: 0 });
    let aligned;
    for (let attempt = 0; attempt < 100; attempt++) {
      aligned = (await post(`/turns/${alignId}/next`, { tabId, consumerId })).step.session.turns.at(-1);
      if (aligned.status !== 'running') break;
      await delay(20);
    }
    assert.equal(rounds, 5);
    assert.equal(aligned.status, 'complete');
    const directId = randomUUID();
    const directStart = await post('/turns', { sessionId: initial.step.session.id, turnId: directId,
      question: '현재 목차 첫 5개 제목과 연결 여부, 전체 목차 항목 수, 현재 PDF 페이지를 알려 주세요. 조회만 수행해 주세요.', context });
    assert.equal(directStart.step.session.turns.at(-1).executionMode, 'direct');
    for (const expected of ['viewer.outline', 'viewer.state']) {
      let command;
      for (let attempt = 0; attempt < 100 && !command; attempt++) {
        command = (await post(`/turns/${directId}/next`, { tabId, consumerId })).step.command;
        if (!command) await delay(20);
      }
      assert.equal(command.action, expected);
      await post(`/turns/${directId}/begin`, { tabId, consumerId, commandId: command.id });
      const data = expected === 'viewer.outline' ? { status: 'ok', entries: Array.from({ length: 213 }, (_, i) => ({ title: `Chapter ${i}`, key: String(i), page: null, depth: 0 })) } : { page: 74, pageCount: 290 };
      assert.equal((await post(`/turns/${directId}/receipt`, { context, consumerId, receipt: { commandId: command.id, status: 'done', data } })).status, 202);
    }
    let directTurn;
    for (let attempt = 0; attempt < 100; attempt++) {
      directTurn = (await post(`/turns/${directId}/next`, { tabId, consumerId })).step.session.turns.at(-1);
      if (directTurn.status !== 'running') break;
      await delay(20);
    }
    assert.equal(directTurn.status, 'complete');
    assert.match(directTurn.answer, /213개/);
    assert.equal(rounds, 5, 'direct structured reads do not use the language model');

    const partialId = randomUUID();
    await post('/turns', { sessionId: initial.step.session.id, turnId: partialId, question: '목차 항목을 실제 페이지에 연결해', context });
    let partialCommand;
    for (let attempt = 0; attempt < 100 && !partialCommand; attempt++) {
      partialCommand = (await post(`/turns/${partialId}/next`, { tabId, consumerId })).step.command;
      if (!partialCommand) await delay(20);
    }
    assert.equal(partialCommand.action, 'outline.align');
    await post(`/turns/${partialId}/begin`, { tabId, consumerId, commandId: partialCommand.id });
    await post(`/turns/${partialId}/receipt`, { context, consumerId, receipt: { commandId: partialCommand.id, status: 'failed',
      data: { linked: 1, total: 2, matched: 1, unresolved: 1, unresolvedEntries: [{ key: '1', title: 'Missing section', candidates: [9] }] } } });
    let partialTurn;
    for (let attempt = 0; attempt < 100; attempt++) {
      partialTurn = (await post(`/turns/${partialId}/next`, { tabId, consumerId })).step.session.turns.at(-1);
      if (partialTurn.status !== 'running') break;
      await delay(20);
    }
    assert.equal(rounds, 6, 'unresolved outline entries are handed to the language model');
    assert.equal(partialTurn.executionMode, undefined);
    const handoff = prompts.at(-1).at(-1);
    assert.equal(handoff.tool_call_id, 'direct-align');
    assert.deepEqual(JSON.parse(handoff.content).data.unresolvedEntries[0].candidates, [9]);
    const sessionId = initial.step.session.id;
    const interrupted = randomUUID();
    await post('/turns', { sessionId, turnId: interrupted, question: 'Check', context });
    for (let i = 0; i < 100 && rounds < 7; i++) await delay(20);
    assert.equal((await post(`/turns/${interrupted}/cancel`, { tabId, sessionId })).status, 200);
    const after = randomUUID();
    await post('/turns', { sessionId, turnId: after, question: 'Continue', context });
    let resumed;
    for (let i = 0; i < 100; i++) {
      resumed = (await post(`/turns/${after}/next`, { tabId, consumerId })).step.session.turns.at(-1);
      if (resumed.status !== 'running') break;
      await delay(20);
    }
    assert.equal(resumed.status, 'complete');
    assert.equal(rounds, 8);
    assert.equal(JSON.stringify(prompts[7].slice(0, prompts[6].length)), JSON.stringify(prompts[6]));
    assert.match(prompts[7].at(-2).content, /cancelled/);
  } finally {
    gate.resolve();
    if (server) await new Promise(resolve => server.close(resolve));
    await pool?.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
});
