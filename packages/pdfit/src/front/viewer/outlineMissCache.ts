import type { OutlineMissCache } from '../../common/outlines/bookstoreOutline.js';
import { pageRevisionFromUrl } from '../api/pageRevision.js';

// Never persist titles or document URLs. Version the matcher independently of
// the document, and expire negative results even when the source is unchanged.
const storageKey = 'pdfit:outline:no-destination:v1';
const lifetime = 60 * 60 * 1000;

export function outlineMissCache(url: string): OutlineMissCache | undefined {
  if (!pageRevisionFromUrl(url)) return;
  return async (rows, pageCount) => {
    const bytes = new TextEncoder().encode(JSON.stringify([url, pageCount, rows]));
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const key = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    function recent(): [string, number][] {
      try {
        const entries = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
        const now = Date.now();
        return entries.filter((item: unknown) => Array.isArray(item) && /^[a-f0-9]{64}$/.test(item[0]) &&
          Number.isSafeInteger(item[1]) && item[1] <= now && now - item[1] < lifetime).slice(-32);
      } catch { return []; }
    }
    return {
      hit: recent().some(([digest]) => digest === key),
      remember() {
        try { localStorage.setItem(storageKey, JSON.stringify([...recent().slice(-31), [key, Date.now()]])); }
        catch { /* A disabled or full cache must not change the visible outline. */ }
      },
    };
  };
}
