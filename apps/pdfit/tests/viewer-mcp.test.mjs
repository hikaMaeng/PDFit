import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connection, createMcpSettings, summary, updateSelection } from '../dist/server/services/mcpSettings.js';
import { callMcpTool, listMcpTools } from '../dist/server/services/mcpClient.js';
import { answerBookQuestion } from '../../../packages/pdfit/dist/server/book-bot/answer.js';
import { runBookAgent } from '../../../packages/pdfit/dist/server/book-bot/agent.js';
import { parseBookBotToolActivity } from '../../../packages/pdfit/dist/common/protocol/book-bot/toolActivity.js';

const endpoint = { name: 'Catalog', url: 'https://example.org/mcp', token: 'test-only' };
const tool = { name: 'lookup.item', description: 'Sample', inputSchema: { type: 'object' } };
function fixture() {
  const calls = [];
  const request = async (url, options) => {
    const { method, headers, body, redirect } = options;
    assert.equal(url, endpoint.url);
    assert.equal(redirect, 'error');
    assert.equal(headers.get('Authorization'), 'Bearer test-only');
    if (method === 'DELETE') { calls.push(method); return new Response(null, { status: 204 }); }
    const rpc = JSON.parse(body);
    calls.push(rpc);
    const reply = result => ({ jsonrpc: '2.0', id: rpc.id, result });
    if (rpc.method === 'initialize') return Response.json(reply({
      capabilities: { tools: {} }, protocolVersion: '2025-06-18',
    }), { headers: { 'mcp-session-id': 'session' } });
    assert.equal(headers.get('mcp-session-id'), 'session');
    assert.equal(headers.get('mcp-protocol-version'), '2025-06-18');
    if (rpc.method === 'notifications/initialized') {
      assert.equal(rpc.id, undefined);
      return new Response(null, { status: 202 });
    }
    if (rpc.method === 'tools/list') return Response.json(reply(rpc.params.cursor
      ? { tools: [{ ...tool, name: 'other' }] } : { tools: [tool], nextCursor: '2' }));
    const event = JSON.stringify(reply({ structuredContent: { code: 71 }, content: [] }));
    return new Response('data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\ndata: ' + event + '\r\n\r\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  };
  return { request, calls };
}

test('MCP negotiates sessions, paginates and reads the matching SSE reply', async () => {
  const { request, calls } = fixture();
  assert.deepEqual((await listMcpTools(endpoint, request)).map(item => item.name), ['lookup.item', 'other']);
  assert.deepEqual(await callMcpTool(endpoint, request, tool.name, { key: 1 }), { data: { code: 71 } });
  assert.deepEqual(calls.map(call => call.method ?? call), ['initialize', 'notifications/initialized',
    'tools/list', 'tools/list', 'DELETE', 'initialize', 'notifications/initialized', 'tools/call', 'DELETE']);
  assert.deepEqual(calls.at(-2).params, { name: tool.name, arguments: { key: 1 } });
});

test('MCP never copies a saved credential to a different endpoint or the settings response', () => {
  const service = { ...endpoint, tools: [tool] };
  for (const url of ['file:///tmp/x', 'https://user@example.org', 'https://example.org/#x']) {
    assert.equal(connection({ ...endpoint, url }), null);
  }
  assert.equal(connection({ ...endpoint, token: undefined }, service).token, endpoint.token);
  assert.equal(connection({ ...endpoint, token: '' }, service).token, undefined);
  assert.equal(connection({ name: 'New', url: endpoint.url + '/new' }, service).token, undefined);
  assert.equal(JSON.stringify(summary(service)).includes(endpoint.token), false);
});

test('MCP requires opt-in, distinguishes duplicate names and rechecks permissions before invoking', async () => {
  let allowed = true;
  const { request, calls } = fixture();
  const services = [];
  const pool = { query: async (_, [key]) => ({ rows: services.filter(s => key.endsWith('%') || key.endsWith(s.id))
    .map(s => ({ value: JSON.stringify(s) })) }) };
  const settings = createMcpSettings(pool, () => allowed, request);
  const discovered = await settings.discover(endpoint);
  services.push(discovered);
  assert.deepEqual((await settings.botTools()).tools, []);
  assert.equal(updateSelection(discovered, { enabled: true, selected: ['bad'] }), null);
  const select = s => updateSelection(s, { enabled: true, selected: [tool.name] });
  services[0] = select(discovered);
  services.push(select(await settings.discover(endpoint)));
  const refreshed = await settings.discover(endpoint, services[0]);
  assert.deepEqual(refreshed.selected, [tool.name]);
  assert.deepEqual((await settings.discover(endpoint, { ...refreshed, tools: [] })).selected, []);
  const bot = await settings.botTools();
  assert.equal(bot.tools.length, 2);
  assert.equal(bot.labels.get(bot.tools[0].function.name), 'MCP · Catalog · lookup.item');
  assert.notEqual(bot.tools[0].function.name, bot.tools[1].function.name);
  assert.ok(!JSON.stringify(bot.tools).includes(endpoint.token));
  const name = bot.tools[0].function.name;
  assert.equal(parseBookBotToolActivity({ name, step: 1, status: 'done' }).name, name);
  const count = calls.length;
  services[0].enabled = false;
  assert.equal((await bot.invoke(name, {})).error, 'mcp_unavailable');
  services[0].enabled = true;
  services[0].revision = 'changed';
  assert.equal((await bot.invoke(name, {})).error, 'mcp_unavailable');
  allowed = false;
  assert.deepEqual((await settings.botTools()).tools, []);
  await assert.rejects(settings.discover(endpoint));
  assert.equal(calls.length, count);
});

test('bot only dispatches advertised MCP names and can continue after malformed arguments and outages', async () => {
  const name = 'mcp_lookup_0123456789ab';
  const statuses = [];
  const inputs = [];
  const messages = [];
  const reply = await runBookAgent({
    messages, book: { filename: 'test.pdf' }, fits: () => true,
    mcpTools: { tools: [{ function: { name } }], async invoke(_, args) {
      inputs.push(args);
      if (args.fail) throw new Error('secret');
      return { data: ['ok'] };
    } },
    complete: async () => messages.length ? { content: 'Done', toolCalls: [] } : { content: '',
      toolCalls: ['{}', '[]', '{"fail":true}', '{"code":7}'].map((args, index) =>
        ({ id: String(index), type: 'function', function: { name: index ? name : 'mcp_fake', arguments: args } })) },
    onToolActivity: event => { if (event.status !== 'running') statuses.push(event.status); },
  });
  assert.equal(reply.answer, 'Done');
  assert.deepEqual(statuses, ['failed', 'failed', 'failed', 'done']);
  assert.deepEqual(inputs, [{ fail: true }, { code: 7 }]);
  assert.deepEqual(messages.slice(1).map(m => JSON.parse(m.content)), [
    { error: 'unknown_tool' }, { error: 'invalid_arguments' }, { error: 'mcp_unavailable' }, { data: ['ok'] },
  ]);
});

test('an oversized MCP schema cannot crowd out built-ins or authorize an unadvertised call', async () => {
  const name = 'mcp_lookup_abcdef123456';
  const tools = [name, 'mcp_large_0123456789ab'].map((name, index) => ({
    type: 'function', function: { name, description: 'lookup', parameters: {
      type: 'object', description: index ? 'x'.repeat(100000) : 'short',
    } },
  }));
  const inputs = [];
  let round = 0;
  const result = await answerBookQuestion({
    source: { title: 'test' }, book: { filename: 'test.pdf' }, store: {}, turns: [],
    question: 'look up 1', language: 'en', currentPage: 1, onPart() {},
    model: { model: 'test', baseUrl: 'http://example.org/v1', headers: {} },
    searchWeb: async () => [], mcpTools: { tools, labels: new Map([[name, 'MCP · Catalog · lookup']]),
      async invoke(key) { inputs.push(key); return { data: 'ok' }; } },
    request: async (_, init) => {
      const payload = JSON.parse(init.body);
      const names = payload.tools.map(tool => tool.function.name);
      assert.ok(names.includes('search_web'));
      assert.ok(names.includes(name));
      assert.ok(!names.includes(tools[1].function.name));
      const call = round++ === 0;
      const message = call ? { tool_calls: tools.map((tool, index) => ({
        type: 'function', id: String(index), function: { name: tool.function.name, arguments: '{}' },
      })) } : { content: 'Done' };
      return Response.json({ choices: [{ message, finish_reason: call ? 'tool_calls' : 'stop' }] });
    },
  });
  assert.deepEqual(inputs, [name]);
  assert.equal(result.parts[0].name, 'MCP · Catalog · lookup');
  assert.equal(result.parts[1].status, 'failed');
});
