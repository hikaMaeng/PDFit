import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

function sample(schema) {
  if (schema.enum) return schema.enum[0];
  if (schema.anyOf) return sample(schema.anyOf[0]);
  switch (schema.type) {
    case 'object': return Object.fromEntries(schema.required.map(key => [key, sample(schema.properties[key])]));
    case 'array': return Array.from({ length: schema.minItems ?? 1 }, () => sample(schema.items));
    case 'boolean': return true;
    case 'integer': case 'number': return Math.min(schema.maximum ?? 1, Math.max(1, schema.minimum ?? 0));
    case 'null': return null;
    case 'string': return ['x', 'A.pdf', '1', '2026-12-01', '#ffffff', 'a'.repeat(64), randomUUID()]
      .find(value => value.length >= (schema.minLength ?? 0) && (!schema.pattern || new RegExp(schema.pattern).test(value)));
    default: throw new Error('Missing example for ' + JSON.stringify(schema));
  }
}

for (const bot of ['bot2', 'librarian']) {
  const viewer = bot === 'bot2';
  const load = file => import('../../../packages/pdfit-' + bot + '/dist/' + file + '.js');
  const { actionCatalog } = await load('common/actions');
  const { newState, modelMessages, acceptReceipt } = await load('server/index');
  const { verifiedAnswer } = await load('server/execution');
  const { recordAttempt } = await load('server/reconcile');
  const tools = await load('server/tools');
  const { cancellationResult } = await load('front/actions');

  test(bot + ' requires full comment IDs and verifies a corrected lookup against the same book', async () => {
    const { rejected, corrected } = await load('server/execution');
    const book = { folder: 'F', filename: 'a.pdf' };
    const id = randomUUID();
    const args = { ...book, id: id.slice(0, 8) };
    const request = { action: 'comments.list', args };
    const signal = new AbortController().signal;
    const bad = viewer
      ? await tools.invokeBot2Tool('execute_action', request, { surface: 'viewer', book }, {}, signal)
      : await tools.invokeLibrarianTool('execute_action', request, {}, signal);
    assert.equal(bad.status, 'failed');
    assert.match(bad.result.message, /UUID/);
    const step = { id: 'step', action: request.action, status: 'failed' };
    const state = { turn: { steps: [step] }, recoveredSteps: [] };
    rejected(state, step, args);
    corrected(state, step.action, { ...book, folder: 'other' }, { comments: [{ id }] });
    corrected(state, step.action, book, { comments: [] });
    corrected(state, step.action, book, { comments: [{ id }, { id: id.slice(0, 8) + randomUUID().slice(8) }] });
    assert.equal(step.recovered, undefined);
    corrected(state, step.action, { ...book, listPage: 1 }, { comments: [{ id }] });
    assert.equal(step.recovered, 'retry');
  });

  test(bot + ' distinguishes explicit MCP errors from unreadable results', async () => {
    const { externalResult } = await load('server/index');
    for (const error of ['mcp_tool_failed', 'mcp_unavailable', 'unknown_tool']) {
      assert.equal(externalResult({ error }).status, 'failed');
    }
    assert.equal(externalResult({ error: 'mcp_unsupported_content' }).status, 'unknown');
    assert.deepEqual(externalResult({ data: [42] }).result, { status: 'done', data: [42] });
  });

  test(bot + ' matches the requested job and confirms terminal cancellation', () => {
    for (const source of ['ocr', 'study', 'education']) {
      const check = (status, id = 'a') => {
        const job = { id, [source === 'study' ? 'phase' : 'status']: status };
        return cancellationResult({ status: 200, data: source === 'ocr' ? { job } : job }, 'a', source).receiptStatus;
      };
      assert.equal(cancellationResult({ status: 200, data: null }, 'a', source).receiptStatus, 'unknown');
      assert.equal(check('cancelled', 'b'), 'unknown');
      assert.equal(check('cancelled'), 'done');
      assert.equal(check('running'), 'pending');
      assert.equal(check('completed'), 'failed');
      assert.equal(check('failed'), 'failed');
    }
  });

  test(bot + ' passes each catalog action through dispatch, four receipt states and the next turn', async () => {
    const signal = new AbortController().signal;
    assert.equal(new Set(actionCatalog.map(spec => spec.id)).size, actionCatalog.length);
    for (const spec of actionCatalog) {
      const args = sample(spec.parameters);
      const context = { tabId: randomUUID(), surface: 'library' };
      if (viewer && !(spec.surfaces?.length === 1 && spec.surfaces[0] === 'library')) {
        Object.assign(context, { surface: 'viewer', book: { folder: 'F', filename: 'A.pdf' }, page: 9,
          pageCount: 99, revision: 'a', viewer: { access: spec.id === 'viewer.sample_add' ? 'sample' : 'local',
            metadataEnabled: true, documentId: 'test' } });
      }
      const request = { action: spec.id, args };
      const { command } = viewer ? await tools.invokeBot2Tool('execute_action', request, context, {}, signal)
        : await tools.invokeLibrarianTool('execute_action', request, {}, signal);
      assert.equal(command?.action, spec.id);
      const offered = tools[bot + 'Tools']({}, context);
      for (const status of ['done', 'failed', 'pending', 'unknown']) {
        const state = newState({ turnId: randomUUID(), context, question: '검사' }, null, 'test', null);
        const call = { id: randomUUID(), type: 'function', function: { name: 'execute_action', arguments: JSON.stringify(request) } };
        state.messages.push({ role: 'assistant', content: '', tool_calls: [call] });
        state.pending = { command, toolCallId: call.id, issuedAt: Date.now() };
        state.turn.steps.push({ id: command.id, action: spec.id, label: spec.label, status: 'running' });
        recordAttempt(state, command.id, command.action, command.args);
        const data = { id: args.id ?? command.id, job: { id: 'job' }, batch: { id: 'batch' }, status: 'ok',
          total: 0, entries: [], page: 1, pageCount: 99, imageBase64: 'AA==', mimeType: 'image/png' };
        acceptReceipt({ state }, { context, receipt: { commandId: command.id, status, data, message: 'fixture' } });
        const reply = state.messages.at(-1);
        assert.equal(reply.tool_call_id, call.id, spec.id);
        assert.equal(JSON.parse(reply.content).status, status, spec.id);
        const sent = modelMessages(state, offered, 100000);
        Object.assign(state.turn, verifiedAnswer(state, '검사 결과'));
        assert.equal(state.turn.status, status === 'done' ? 'complete' : 'incomplete', spec.id + ' ' + status);
        state.messages.push({ role: 'assistant', content: '검사 결과' });
        const next = newState({ turnId: randomUUID(), context, sessionId: 's', question: '다음' }, null, 'test', { state });
        const messages = modelMessages(next, offered, 100000);
        assert.deepEqual(messages.slice(0, sent.length), sent, spec.id);
        assert.equal(messages[sent.length].content, '검사 결과');
      }
    }
  });
}
