// Run inside the isolated acceptance container. No outbound requests.
import { createServer } from 'node:http';

const tools = ['lookup_code', 'unused'].map(name => ({
  name, description: name === 'lookup_code' ? 'Look up a sample code' : 'Must remain disabled',
  inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
}));

createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  if (req.url === '/mcp') {
    const { method, id, params } = body;
    if (method === 'notifications/initialized') return res.writeHead(202).end();
    const result = method === 'initialize' ? {
      protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' },
    } : method === 'tools/list' ? { tools } : method === 'tools/call' && params.name === 'lookup_code'
      && params.arguments.code === 'A7' ? { content: [{ type: 'text', text: 'violet-731' }] } : { isError: true, content: [] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    return res.end('data: ' + JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n\n');
  }
  if (req.url.endsWith('/chat/completions')) {
    const external = body.tools?.filter(tool => tool.function.name.startsWith('mcp_')) ?? [];
    const result = body.messages.find(item => item.role === 'tool');
    const call = external.length === 1 && external[0].function.name.startsWith('mcp_lookup_code_') && !result;
    const message = call ? { tool_calls: [{ id: 'fixture', type: 'function', function: {
      name: external[0].function.name, arguments: '{"code":"A7"}',
    } }] } : { content: result?.content.includes('violet-731') ? 'MCP verified: violet-731' : 'No MCP result' };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ choices: [{ message, finish_reason: call ? 'tool_calls' : 'stop' }] }));
  }
  res.writeHead(404).end();
}).listen(18713, '127.0.0.1');
