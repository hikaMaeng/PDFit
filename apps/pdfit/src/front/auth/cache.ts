// The page can start validation before the worker has opened Cache Storage.
// Storage contains only hashed URL keys and server validators, never book data.
const prefix = 'pdfit.read.v2.';
const validTag = /^(?:W\/)?"[a-zA-Z0-9_+/=-]{1,128}"$/;

const libraryRead = /^\/api\/(?:folders(?:\/recent-books|\/[^/]+\/files(?:\/[^/]+\/thumbnail)?)?|(?:viewer-state|outlines)\/[^/]+\/[^/]+|covers|tags(?:\/.*)?|tag-folders|favorites(?:\/.*)?|book-sharing(?:\/books\/[^/]+)?|drive\/mounts\/[^/]+\/books\/[^/]+\/cover)\/?$/i;

const tiers = ['sessionStorage', 'localStorage'] as const;

export function clearOtherReadCaches(account?: string) {
  const stale = (key: string) => key.startsWith('pdfit.read.') && (!account || key !== prefix + account);
  for (const tier of tiers) {
    try {
      const storage = window[tier];
      for (let i = storage.length - 1; i >= 0; i--) {
        const key = storage.key(i);
        if (key && stale(key)) storage.removeItem(key);
      }
    } catch { /* Storage may be disabled. */ }
  }
  try {
    if ('caches' in window) void caches.keys().then(keys =>
      Promise.all(keys.filter(stale).map(key => caches.delete(key)))).catch(() => {});
  } catch { /* Restricted browsing context. */ }
}

// Only a confirmed deletion clears durable preferences and cover thumbnails.
// A normal sign-out keeps these for the next session.
export async function clearDeletedAccountData(account: string) {
  const suffix = '.account.' + encodeURIComponent(account);
  const owned = (key: string) => (key.startsWith('pdfit.read.') && key.endsWith('.' + account)) || (key.startsWith('pdfit') && key.endsWith(suffix));
  for (const tier of tiers) {
    try {
      const storage = window[tier];
      for (let i = storage.length - 1; i >= 0; i--) {
        const key = storage.key(i);
        if (key && owned(key)) storage.removeItem(key);
      }
    } catch { /* Each browser storage area can be disabled independently. */ }
  }
  try {
    const storage = window.caches;
    const keys = await storage.keys();
    await Promise.allSettled(keys.filter(owned).map(key => storage.delete(key)));
  } catch { /* Cache Storage may be unavailable. */ }
}

export function startReadCache(account: string) {
  clearOtherReadCaches(account);
  try {
    if (!window.isSecureContext || !navigator.serviceWorker || !window.crypto?.subtle) return;
    void navigator.serviceWorker.register('/pdfit-cache.js', { scope: '/', updateViaCache: 'none' }).catch(() => {});
  } catch { return; }
  const key = prefix + account;
  const read = (tier: typeof tiers[number]): Record<string, string> => {
    try {
      const data = JSON.parse(window[tier].getItem(key) || '{}');
      if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    } catch { /* Storage may be disabled. */ }
    return {};
  };
  let closed = false;
  async function validator(request: Request, headers: Headers) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(request.url));
    const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const tag = read('sessionStorage')[id] ?? read('localStorage')[id];
    if (typeof tag === 'string' && validTag.test(tag)) headers.set('X-Pdfit-Validator', tag);
    return (response: Response) => {
      if (closed) return;
      const next = response.headers.get('ETag');
      const size = Number(response.headers.get('Content-Length'));
      const type = response.headers.get('Content-Type') ?? '';
      const limitBytes = type.startsWith('image/') ? 1024 * 1024 : 256 * 1024;
      if (response.status !== 200 || !(size > 0 && size <= limitBytes) || !next || !validTag.test(next) ||
          !response.headers.get('Cache-Control')?.includes('must-revalidate')) return;
      for (const tier of tiers) {
        try {
          const data = read(tier);
          if (data[id] === next) continue;
          delete data[id];
          data[id] = next;
          const limit = tier === 'sessionStorage' ? 32 : 128;
          const keep = Object.entries(data).slice(-limit);
          window[tier].setItem(key, JSON.stringify(Object.fromEntries(keep)));
        } catch { /* A missing hint only costs a cache lookup. */ }
      }
    };
  }
  return {
    hint(request: Request, headers: Headers) {
      if (closed || request.method !== 'GET' || request.cache === 'no-store' || request.cache === 'reload' ||
          !navigator.serviceWorker.controller || headers.has('Range') || headers.has('If-None-Match') ||
          !libraryRead.test(new URL(request.url).pathname)) return;
      return validator(request, headers);
    },
    close() {
      closed = true;
      for (const tier of tiers) {
        try { window[tier].removeItem(key); } catch { /* Storage disabled. */ }
      }
      try { navigator.serviceWorker.controller?.postMessage({ purge: account }); } catch { /* Worker stopped. */ }
      try {
        if ('caches' in window) void caches.delete(key).catch(() => {});
      } catch { /* Storage disabled. */ }
    },
  };
}
