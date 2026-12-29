import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import express from 'express';
import { setTimeout as delay } from 'node:timers/promises';
import { Bot2Store } from '../dist/server/store.js';
import { createBot2Router } from '../dist/server/index.js';
import { PostgresMetadataStore } from '../../pdfit/dist/server/postgres/index.js';

test('a viewer can finish a saved OCR round without a browser poll, then still requires the tab for edits',
  { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async () => {
    const connectionString = process.env.PDFIT_TEST_DATABASE_URL;
    const schema = 'ocr_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Pool({ connectionString });
    const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
    let server, service;
    try {
      await admin.query('CREATE SCHEMA ' + schema);
      const book = { folder: 'fixture', filename: 'manual.pdf' };
      const context = { tabId: randomUUID(), surface: 'viewer', book, revision: 'one', viewer: { access: 'local' }, page: 16, pageCount: 100 };
      const results = [];
      const store = new Bot2Store(pool);
      await store.list();
      service = createBot2Router({ pool, async readSavedPages(_book, _revision, indices) {
        return { sourceRevision: 'stable', pages: indices.map(i => ({ text: 'page ' + (i + 1) })) };
      }, async complete(messages) {
        const last = messages.at(-1);
        if (last.role === 'tool') {
          results.push(JSON.parse(last.content));
          return { content: 'Read 9 to 13.', toolCalls: [] };
        }
        const write = last.content.startsWith('Align');
        return { content: '', toolCalls: [{ id: 'tool', type: 'function', function: write
          ? { name: 'pdfit_outline__align', arguments: '{}' }
          : { name: 'pdfit_ocr__read_pages', arguments: '{"from":9,"to":13}' } }] };
      } });
      const app = express();
      app.use(express.json(), service.router);
      server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
      async function run(question) {
        const turnId = randomUUID();
        const response = await fetch('http://127.0.0.1:' + server.address().port + '/turns', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ context, turnId, question }),
        });
        const body = await response.text();
        assert.equal(response.status, 202, body.slice(0, 450));
        for (let i = 0; i < 150; i++) {
          const row = await store.run(turnId);
          if (row.phase !== 'processing') return row;
          await delay(20);
        }
        assert.fail('model never advanced');
      }
      const finished = await run('Read 9 to 13.');
      assert.equal(finished.phase, 'finished');
      assert.equal(finished.state.turn.status, 'complete');
      assert.equal(finished.state.turn.answer, 'Read 9 to 13.');
      assert.equal(finished.state.turn.steps[0].action, 'ocr.read_pages');
      assert.equal(finished.state.turn.steps[0].status, 'done');
      assert.deepEqual(results[0].data.pages.map(p => p.page), [9, 10, 11, 12, 13]);
      const waiting = await run('Align these entries');
      assert.equal(waiting.phase, 'waiting');
      assert.equal(waiting.state.pending.command.action, 'outline.align');
      assert.equal(waiting.state.pending.delivered, false);
    } finally {
      service?.stop();
      server?.close();
      server?.closeAllConnections();
      await pool.end();
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
      await admin.end();
    }
  });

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
      assert.equal(await b.asset(saved.images[0].id), null);
    }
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
    const peer = new Bot2Store(pools[0]);
    await peer.expire('new-router', () => false);
    assert.equal((await a.run(orphanId)).phase, 'processing', 'a different server cannot decide that the owner died');
    const age = async id => pools[0].query("UPDATE pdfit_bot2_turns SET expires_at=now()-interval '1 second' WHERE id=$1", [id]);
    assert.equal(await a.renewProcessing(orphanId, randomUUID()), false);
    assert.equal(await a.renewProcessing(orphanId, orphan.lease), true);
    await peer.expire('new-router', () => false);
    assert.equal((await a.run(orphanId)).phase, 'processing');
    orphan.state.modelRounds = 5;
    orphan.state.turn.rounds = Array.from({ length: 4 }, (_, i) => ({ number: i + 1, elapsedMs: 1000, inputCharacters: 20, toolCalls: 1 }));
    orphan.state.turn.steps.push({ id: randomUUID(), action: 'ocr.read_pages', label: '여러 쪽 OCR 조회', status: 'done' });
    await a.save(orphan, 'processing');
    await age(orphanId);
    assert.equal(await a.renewProcessing(orphanId, orphan.lease), false);
    assert.equal(await a.save(orphan, 'finished'), false);
    await peer.expire('new-router', () => false);
    const stopped = (await a.session(orphan.sessionId)).turns[0];
    assert.equal(stopped.status, 'incomplete');
    assert.deepEqual(stopped.interruption, { reason: 'worker_expired', round: 5 });
    assert.equal(stopped.steps[0].status, 'done');
    assert.equal(await a.renewProcessing(orphanId, orphan.lease), false);
    assert.equal(await a.save(orphan, 'finished'), false);
    const legacy = '실행 연결이 끊겼습니다. 완료된 작업과 결과가 확인되지 않은 작업을 확인한 뒤 다시 요청할 수 있습니다.';
    await pools[0].query("UPDATE pdfit_bot2_turns SET state=jsonb_set(state #- '{turn,interruption}', '{turn,answer}', to_jsonb($2::text)) WHERE id=$1", [orphanId, legacy]);
    assert.deepEqual((await a.session(orphan.sessionId)).turns[0].interruption, { reason: 'legacy', round: 5 });
    assert.equal((await a.run(orphanId)).state.turn.answer, legacy);

    for (const [delivered, started, reason] of [[false, false, 'browser_unclaimed'], [true, false, 'browser_unstarted'], [true, true, 'browser_result']]) {
      const id = randomUUID();
      const pending = { ...state.pending, delivered, started };
      const waiting = await a.start({ ...input, turnId: id }, { ...state, owner: 'old-router', pending, turn: { ...state.turn, id } });
      await a.save(waiting, 'waiting');
      assert.equal(await a.renewProcessing(id, waiting.lease), false);
      await age(id);
      await peer.expire('new-router', () => false);
      const turn = (await a.session(waiting.sessionId)).turns[0];
      assert.equal(turn.interruption.reason, reason);
      assert.equal(turn.steps[0].status, started ? 'unknown' : 'failed');
    }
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
    const viewer = new AbortController();
    const started = Promise.withResolvers();
    app.use('/api/bot2', createBot2Router({ pool, viewerSignal: () => viewer.signal, async complete(messages, tools, _signal, _progress, previousRouting) {
      if (rounds === 8) {
        started.resolve(_signal);
        return new Promise((_, reject) => _signal.addEventListener('abort', () => reject(_signal.reason), { once: true }));
      }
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
    const peer = new Bot2Store(pool);
    await peer.expire('other-server', () => false);
    assert.equal((await peer.run(turnId)).phase, 'processing');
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
    assert.match(prompts[2].at(-1).content, /PDFit context unchanged/);
    assert.ok(prompts[2].every(m => !('contextRange' in m)));
    assert.equal(JSON.stringify(prompts[2].slice(0, prompts[1].length)), JSON.stringify(prompts[1]), 'completed conversation retains the actual prior model prefix');
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await post(`/turns/${followupId}/next`, { tabId, consumerId });
      if (result.step.session.turns.at(-1).status !== 'running') break;
      await delay(20);
    }
    const alignId = randomUUID();
    await post('/turns', { sessionId: initial.step.session.id, turnId: alignId, question: 'Align outline',
      context: { ...context, page: 2, pageText: 'new page evidence' } });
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
    assert.match(prompts[3].at(-1).content, /new page evidence/);
    assert.ok(!prompts[3].at(-1).content.includes(tabId));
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
    assert.match(handoff.tool_call_id, /^direct-/);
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
    const closing = randomUUID();
    assert.equal((await post('/turns', { sessionId, turnId: closing, question: 'Explain this page', context })).status, 202);
    const signal = await started.promise;
    assert.equal(signal.aborted, false);
    viewer.abort();
    assert.equal(signal.aborted, true);
    let final;
    for (let i = 0; i < 100; i++) {
      final = (await post('/turns/' + closing + '/next', { tabId, consumerId })).step.session.turns.at(-1);
      if (final.status !== 'running') break;
      await delay(20);
    }
    assert.equal(final.status, 'cancelled');
  } finally {
    gate.resolve();
    if (server) await new Promise(resolve => server.close(resolve));
    await pool?.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
});

test('bot2 leases expire by DB time and late comment evidence never restarts a run',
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
    await pool.query('CREATE TABLE book_comments(id uuid PRIMARY KEY,folder text,filename text,body text,images jsonb)');
    const a = new Bot2Store(pool);
    await a.list();
    const b = new Bot2Store(pool);
    const book = { folder: 'Books', filename: 'example.pdf' };
    const tabId = randomUUID(), consumerId = randomUUID();
    async function start() {
      const id = randomUUID();
      return a.start({ turnId: id }, {
        context: { tabId, book }, owner: 'A', messages: [], modelRounds: 1, pendingImages: [],
        turn: { id, question: 'comment', answer: '', status: 'running', steps: [] },
      });
    }
    const age = id => pool.query("UPDATE pdfit_bot2_turns SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [id]);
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

    for (const order of ['receipt-first', 'timer-first', 'cancel-first', 'diagram', 'missing-diagram']) {
      const run = await start(), turnId = run.state.turn.id, commandId = randomUUID();
      const command = { id: commandId, action: 'comments.create', kind: 'change', args: { body: 'test', referenceBook: book } };
      if (order.endsWith('diagram')) command.diagram = { id: randomUUID() };
      run.state.turn.steps.push({ id: commandId, action: command.action, status: 'running' });
      run.state.pending = { command, delivered: false };
      assert.equal(await a.save(run, 'waiting'), true);
      await b.claimCommand(turnId, tabId, undefined, consumerId);
      await b.beginCommand(turnId, tabId, commandId, consumerId);
      if (order === 'cancel-first') await b.cancel(turnId, tabId);
      else await age(turnId);
      if (order === 'timer-first') await b.expire('B');
      await pool.query('INSERT INTO book_comments VALUES($1,$2,$3,$4,$5)',
        [commandId, book.folder, book.filename, 'test', JSON.stringify(order === 'diagram' ? [command.diagram] : [])]);
      const result = await a.acceptReceipt(turnId, () => assert.fail('late action replayed'),
        { consumerId, tabId, commandId, digest: 'test', owner: 'A' });
      assert.equal(result.replayed, true);
      assert.equal(result.phase, 'finished');
      const { turn } = (await b.run(turnId)).state;
      assert.equal(turn.status, order === 'cancel-first' ? 'cancelled' : 'incomplete');
      assert.equal(turn.steps[0].status, order === 'missing-diagram' ? 'unknown' : 'done');
      if (order !== 'missing-diagram') assert.match(turn.answer, /이미 저장/);
    }
  });
