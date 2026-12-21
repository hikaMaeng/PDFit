import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type AccountSettingsGrant = {
  accountId: string;
  ai: string[];
  comicAi: string;
  image?: { serverId: number; modelId: string; name: string; override?: string };
};

// Operator-owned migration grants. Never infer network permissions from an editable server row.
export async function readSettingsGrants(state: string): Promise<AccountSettingsGrant[]> {
  let raw: string;
  try { raw = await readFile(path.join(state, 'config', 'account-settings.json'), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const entries: AccountSettingsGrant[] = JSON.parse(raw);
  const ids = new Set<string>();
  for (const grant of entries) {
    if (!grant.accountId || ids.has(grant.accountId)
        || !Array.isArray(grant.ai) || ![...grant.ai, grant.comicAi].every(value => {
          const url = new URL(value);
          return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
        })) throw new Error('Invalid account settings grant');
    ids.add(grant.accountId);
  }
  return entries;
}

export function permitsModelUrl(bases: string[], target: URL): boolean {
  return bases.some(base => {
    const url = new URL(base);
    const prefix = url.pathname.replace(/\/+$/, '');
    return url.origin === target.origin && !target.username && !target.password
      && (target.pathname === prefix || target.pathname.startsWith(prefix + '/'));
  });
}

// ComicAI echoes a model selection. An unknown route must never fall back to the owner's models.
export function relayTarget(selection: { connectionVersion?: unknown } | undefined) {
  const version = selection?.connectionVersion;
  if (typeof version !== 'string' || !version.includes('.')) return undefined;
  const [route, revision, extra] = version.split('.');
  if (!/^[0-9a-f]{40}$/.test(route) || !revision || extra !== undefined) return null;
  return { database: 'pdfit_a_' + route, revision };
}
