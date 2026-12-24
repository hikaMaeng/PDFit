import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connection, createMcpSettings, summary, updateSelection } from '../dist/server/services/mcpSettings.js';
import { callMcpTool, listMcpTools } from '../dist/server/services/mcpClient.js';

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
