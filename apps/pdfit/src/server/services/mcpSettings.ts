import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Pool } from 'pg';
import { callMcpTool, listMcpTools, type McpTool } from './mcpClient.js';

type Service = {
  id: string; revision: string; name: string; url: string; token?: string;
  enabled: boolean; tools: McpTool[]; selected: string[];
};
type Connection = Pick<Service, 'name' | 'url' | 'token'>;
const prefix = 'mcp-service-v1-';

export function connection(input: Partial<Connection>, previous?: Service): Connection | null {
  if (typeof input?.name !== 'string' || typeof input.url !== 'string') return null;
  const name = input.name.trim();
  const url = URL.parse(input.url.trim());
  if (!name || name.length > 100 || /[\x00-\x1f]/.test(name) || !url || url.href.length > 2048
    || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) return null;
  const token = input.token === undefined && previous?.url === url.href ? previous.token : input.token;
  if (token !== undefined && (typeof token !== 'string' || !/^[!-~]{0,4096}$/.test(token))) return null;
  return { name, url: url.href, token: token || undefined };
}

export function summary({ token, tools, ...fields }: Service) {
  return { ...fields, hasToken: !!token, tools: tools.map(({ name, description }) => ({ name, description })) };
}

export function updateSelection(service: Service, input: Partial<Service>): Service | null {
  const { enabled, selected } = input;
  if (typeof enabled !== 'boolean' || !Array.isArray(selected) || selected.length > service.tools.length
    || selected.some(name => !service.tools.some(tool => tool.name === name))) return null;
  return { ...service, enabled, selected: [...new Set(selected)], revision: randomUUID() };
}

function alias(service: Service, name: string) {
  const hash = createHash('sha256').update(service.id + ':' + name).digest('hex').slice(0, 12);
  return 'mcp_' + name.replace(/\./g, '_').slice(0, 47) + '_' + hash;
}

export function createMcpSettings(pool: Pool, permits: (url: string) => boolean, request: typeof fetch) {
  async function list(): Promise<Service[]> {
    const { rows } = await pool.query('SELECT value FROM app_settings WHERE key LIKE $1 ORDER BY key', [prefix + '%']);
    return rows.map(row => JSON.parse(row.value));
  }

  async function get(id: string): Promise<Service | undefined> {
    const { rows } = await pool.query('SELECT value FROM app_settings WHERE key = $1', [prefix + id]);
    return rows.length ? JSON.parse(rows[0].value) : undefined;
  }

  async function discover(endpoint: Connection, previous?: Service): Promise<Service> {
    if (!permits(endpoint.url)) throw new Error('MCP origin denied');
    const tools = await listMcpTools(endpoint, request);
    const same = previous?.url === endpoint.url && previous.token === endpoint.token;
    const selected = same ? previous.selected.filter(name => {
      const current = tools.find(tool => tool.name === name);
      return current && isDeepStrictEqual(current, previous.tools.find(tool => tool.name === name));
    }) : [];
    return { ...endpoint, id: previous?.id ?? randomUUID(), revision: randomUUID(),
      enabled: previous?.enabled ?? true, tools, selected };
  }

  // Optimistic writes also protect a concurrent edit while tools/list is in flight.
  async function save(next: Service | null, previous?: Service) {
    const result = !previous && next
      ? await pool.query('INSERT INTO app_settings(key, value) VALUES ($1,$2)', [prefix + next.id, JSON.stringify(next)])
      : await pool.query(next
        ? 'UPDATE app_settings SET value=$3, updated_at=EXTRACT(EPOCH FROM NOW())::bigint WHERE key=$1 AND value=$2'
        : 'DELETE FROM app_settings WHERE key=$1 AND value=$2',
      [prefix + previous!.id, JSON.stringify(previous), ...(next ? [JSON.stringify(next)] : [])]);
    return result.rowCount === 1;
  }

  async function botTools() {
    const labels = new Map<string, string>();
    const bindings = new Map<string, { id: string; revision: string; name: string }>();
    const tools = (await list()).flatMap(service => {
      if (!service.enabled || !permits(service.url)) return [];
      return service.tools.filter(tool => service.selected.includes(tool.name)).map(tool => {
        const name = alias(service, tool.name);
        labels.set(name, ('MCP · ' + service.name.slice(0, 48) + ' · ' + tool.name).slice(0, 128));
        bindings.set(name, { id: service.id, revision: service.revision, name: tool.name });
        return { type: 'function' as const, function: { name, parameters: tool.inputSchema,
          description: JSON.stringify({ service: service.name, tool: tool.name, description: tool.description }) } };
      });
    });
    return { tools, labels, async invoke(name: string, args: Record<string, unknown>) {
      const binding = bindings.get(name);
      if (!binding) return { error: 'unknown_tool' };
      const current = await get(binding.id);
      if (!current?.enabled || current.revision !== binding.revision || !current.selected.includes(binding.name)
        || !permits(current.url)) return { error: 'mcp_unavailable' };
      return callMcpTool(current, request, binding.name, args);
    } };
  }
  return { list, get, save, discover, permits, botTools };
}
