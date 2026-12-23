import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { Bot2Store } from '../dist/server/store.js';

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
    state.pending = { command: { id: commandId, action: 'viewer.outline', kind: 'read', label: 'Outline', args: {} }, toolCallId: 'call', issuedAt: Date.now() };
    assert.equal(await a.save(run, 'waiting'), true);
    assert.equal((await a.session(run.sessionId)).turns[0].status, 'running');
    assert.deepEqual(await b.list(), []);
    assert.equal(await b.session(run.sessionId), null);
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
