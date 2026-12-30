import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type AccountSettingsGrant = {
  accountId: string;
  ai: string[];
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
        || !Array.isArray(grant.ai) || !grant.ai.every(value => {
          const url = new URL(value);
          return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
        })) throw new Error('Invalid account settings grant');
    ids.add(grant.accountId);
  }
  return entries.map(({ accountId, ai }) => ({ accountId, ai }));
}
