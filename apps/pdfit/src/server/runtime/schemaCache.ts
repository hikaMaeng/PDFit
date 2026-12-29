import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import path from 'node:path';
import type { AccountCleanup } from '../accounts/deletion.js';

export function schemaReceipt(runtimeFile: string, accountId: string) {
  return path.join(path.dirname(runtimeFile), 'schema-' + createHash('sha256').update(accountId).digest('hex'));
}

export function registerSchemaCleanup(deletion: AccountCleanup, runtimeFile: string) {
  deletion.register('schema-cache', async ({ accountId }) => {
    await rm(schemaReceipt(runtimeFile, accountId), { force: true });
    return {};
  });
}

export async function nativeSchemaDigest() {
  if (process.env.PDFIT_FORCE_SCHEMA === '1') return;
  try {
    const { schemaDigest } = JSON.parse(await readFile(new URL('../../../release.json', import.meta.url), 'utf8'));
    if (typeof schemaDigest === 'string' && /^[0-9a-f]{64}$/.test(schemaDigest)) return schemaDigest;
  } catch { /* Development and standalone installs have no native release. */ }
}

// Include object identities, defaults and privileges, excluding volatile
// statistics. A restored database or a changed catalog must be checked again.
export async function catalogKey(pool: Pool, identity: string[]) {
  const { rows } = await pool.query(`
    WITH objects AS (SELECT * FROM pg_class WHERE relnamespace='public'::regnamespace)
    SELECT current_setting('server_version_num') AS version,
      (SELECT oid FROM pg_database WHERE datname=current_database()) AS database,
      (SELECT json_agg(ARRAY[oid::text, relname::text, relkind::text, relowner::text, relacl::text] ORDER BY oid) FROM objects) AS relations,
      (SELECT json_agg(ARRAY[attrelid::text, attnum::text, attname::text, atttypid::text, atttypmod::text,
        attnotnull::text, attisdropped::text, attacl::text, attidentity::text, attgenerated::text] ORDER BY attrelid, attnum)
        FROM pg_attribute WHERE attnum>0 AND attrelid IN (SELECT oid FROM objects)) AS columns,
      (SELECT json_agg(d ORDER BY d.oid) FROM pg_attrdef d WHERE adrelid IN (SELECT oid FROM objects)) AS defaults,
      (SELECT json_agg(i ORDER BY indexrelid) FROM pg_index i WHERE indrelid IN (SELECT oid FROM objects)) AS indexes,
      (SELECT json_agg(c ORDER BY oid) FROM pg_constraint c WHERE connamespace='public'::regnamespace) AS constraints,
      (SELECT json_agg(t ORDER BY oid) FROM pg_trigger t WHERE tgrelid IN (SELECT oid FROM objects)) AS triggers,
      (SELECT json_agg(p ORDER BY oid) FROM pg_proc p WHERE pronamespace='public'::regnamespace) AS functions,
      (SELECT json_agg(e ORDER BY name) FROM pg_available_extensions e WHERE name IN ('textsearch_ko','pgcrypto','vector')) AS extensions
  `);
  return createHash('sha256').update(JSON.stringify([identity, rows])).digest('hex');
}

export async function upgradeIfChanged(file: string, fingerprint: () => Promise<string>, upgrade: () => Promise<void>) {
  let previous: string | undefined;
  try { previous = await readFile(file, 'utf8'); } catch { /* Missing receipts require a full upgrade. */ }
  if (previous && previous === await fingerprint()) return false;
  const temporary = file + '.' + randomUUID();
  async function record(value: string) {
    await writeFile(temporary, value, { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  }
  if (previous) await record('');
  await upgrade();
  try {
    await record(await fingerprint());
  } catch {
    // A read-only configuration directory can still run a complete upgrade.
    console.warn('[maintenance] Cannot save schema check. Will retry on the next startup.');
  }
  return true;
}

export async function upgradeBatch<T>(accounts: T[], upgrade: (account: T) => Promise<void>) {
  for (let index = 0; index < accounts.length; index += 3) {
    const results = await Promise.allSettled(accounts.slice(index, index + 3).map(upgrade));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
}
