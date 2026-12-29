import type { PoolClient } from 'pg';
import { FREE_DRIVE_BRIDGE_PATH, secretPattern, uuidPattern } from '../../common/protocol/free-drive/index.js';
import type { Grant } from './store.js';

// The bridge DELETE is idempotent. Keep the local proof until every grant has
// been acknowledged, including pending pairings and earlier disconnects.
export async function revokeFreeDriveGrants(tenant: Pick<PoolClient, 'query'>, origin: string, send = fetch) {
  const bridge = new URL(origin);
  if (bridge.protocol !== 'https:' || bridge.origin !== origin) throw new Error('Invalid Drive bridge origin');
  const result = await tenant.query<Grant>(`
    SELECT grant_id, request_secret FROM public.free_drive_accounts
    UNION SELECT id, request_secret FROM public.free_drive_pairings
    UNION SELECT grant_id, request_secret FROM public.free_drive_retired
  `);
  let failures = 0;
  const pending = result.rows.values();
  async function drain() {
    for (const { grant_id, request_secret } of pending) {
      try {
        if (!uuidPattern.test(grant_id) || !secretPattern.test(request_secret)) throw new Error('Invalid Drive grant');
        const response = await send(new URL(FREE_DRIVE_BRIDGE_PATH + '/grants/' + grant_id, bridge), {
          method: 'DELETE', headers: { Authorization: 'Bearer ' + request_secret },
          redirect: 'error', signal: AbortSignal.timeout(15_000),
        });
        await response.body?.cancel();
        if (response.status !== 204) failures++;
      } catch { failures++; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, result.rows.length) }, drain));
  if (failures) throw new Error('Drive grant cleanup incomplete');
  return { grants: result.rows.length };
}
