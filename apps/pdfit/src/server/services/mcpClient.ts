type Endpoint = { url: string; token?: string };
type Fields = Record<string, unknown>;
export type McpTool = { name: string; description: string; inputSchema: Fields };
const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];

function object(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function responseFor(response: Response, id: number): Promise<Fields> {
  const stream = response.body;
  if (!stream) throw new Error('Missing MCP response');
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const sse = response.headers.get('content-type')?.startsWith('text/event-stream');
  const result = (raw: string) => {
    const message = JSON.parse(raw);
    if (message?.id !== id || message.jsonrpc !== '2.0') return;
    if (message.error || !object(message.result)) throw new Error('MCP request failed');
    return message.result as Fields;
  };
  let size = 0;
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      size += value?.length ?? 0;
      if (size > 2_097_152) throw new Error('MCP response too large');
      buffer += decoder.decode(value, { stream: !done });
      if (sse) {
        // A server can send progress notifications and keep the connection open after the reply.
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = done ? '' : frames.pop()!;
        for (const frame of frames) {
          const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n');
          if (!data.trim()) continue;
          const payload = result(data);
          if (payload) return payload;
        }
      } else if (done) {
        const payload = result(buffer);
        if (payload) return payload;
      }
      if (done) throw new Error('Missing MCP reply');
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

type Rpc = (method: string, params: Fields) => Promise<Fields>;

async function withSession<T>(endpoint: Endpoint, request: typeof fetch, run: (rpc: Rpc) => Promise<T>) {
  const signal = AbortSignal.timeout(30_000);
  const headers = new Headers({ Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' });
  if (endpoint.token) headers.set('Authorization', 'Bearer ' + endpoint.token);
  let sequence = 0;
  const rpc: Rpc = async (method, params) => {
    const notification = method === 'notifications/initialized';
    const id = ++sequence;
    const response = await request(endpoint.url, {
      method: 'POST', headers: new Headers(headers), redirect: 'error', signal,
      body: JSON.stringify({ jsonrpc: '2.0', ...(!notification && { id }), method, params }),
    });
    if (!response.ok || notification) {
      await response.body?.cancel();
      if (!response.ok) throw new Error('MCP HTTP error');
      return {};
    }
    const session = response.headers.get('mcp-session-id');
    if (method === 'initialize' && session) headers.set('Mcp-Session-Id', session);
    return responseFor(response, id);
  };
  try {
    const init = await rpc('initialize', {
      protocolVersion: versions[0], capabilities: {}, clientInfo: { name: 'PDFit', version: '1' },
    });
    if (typeof init.protocolVersion !== 'string' || !versions.includes(init.protocolVersion)
      || !object(init.capabilities) || !object(init.capabilities.tools)) throw new Error('Incompatible MCP server');
    headers.set('MCP-Protocol-Version', init.protocolVersion);
    await rpc('notifications/initialized', {});
    return await run(rpc);
  } finally {
    if (headers.has('mcp-session-id')) {
      await request(endpoint.url, { method: 'DELETE', headers, redirect: 'error', signal: AbortSignal.timeout(2000) })
        .then(response => response.body?.cancel()).catch(() => undefined);
    }
  }
}

export function listMcpTools(endpoint: Endpoint, request: typeof fetch) {
  return withSession(endpoint, request, async rpc => {
    const tools = new Map<string, McpTool>();
    let cursor: string | undefined;
    let bytes = 0;
    for (let page = 0; page < 32; page++) {
      const result = await rpc('tools/list', { cursor });
      if (!Array.isArray(result.tools)) throw new Error('Invalid MCP catalog');
      for (const tool of result.tools) {
        if (typeof tool?.name !== 'string' || !/^[\w.-]{1,128}$/.test(tool.name) || tools.has(tool.name)
          || !object(tool.inputSchema) || tool.inputSchema.type !== 'object') throw new Error('Invalid MCP tool');
        const description = typeof tool.description === 'string' ? tool.description.slice(0, 1500) : '';
        const entry = { name: tool.name, description, inputSchema: tool.inputSchema };
        bytes += Buffer.byteLength(JSON.stringify(entry));
        if (bytes > 2_097_152 || tools.size >= 1024) throw new Error('MCP catalog too large');
        tools.set(tool.name, entry);
      }
      if (!result.nextCursor) return [...tools.values()];
      if (typeof result.nextCursor !== 'string') throw new Error('Invalid MCP cursor');
      cursor = result.nextCursor;
    }
    throw new Error('Too many MCP pages');
  });
}

export function callMcpTool(endpoint: Endpoint, request: typeof fetch, name: string, args: Fields) {
  return withSession(endpoint, request, async rpc => {
    const result = await rpc('tools/call', { name, arguments: args });
    if (result.isError) return { error: 'mcp_tool_failed' };
    const text = Array.isArray(result.content) ? result.content.flatMap(item =>
      item?.type === 'text' && typeof item.text === 'string' ? [item.text] : []) : [];
    const data = object(result.structuredContent) ? result.structuredContent : text.length ? text : null;
    if (data === null) return { error: 'mcp_unsupported_content' };
    return { data };
  });
}
