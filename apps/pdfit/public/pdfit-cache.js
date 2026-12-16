// Cache Storage never authorizes a read. Even a warm hit requires a live
// matching 304, including after a tab has been restored or a share revoked.
const prefix = 'pdfit.read.v1.';
const budgets = {
  pdf: { count: 2, bytes: 192 * 1024 * 1024 },
  image: { count: 256, bytes: 1024 * 1024 },
  list: { count: 48, bytes: 256 * 1024 },
};
const validTag = /^(?:W\/)?"[a-zA-Z0-9_+/=-]{1,128}"$/;
let epoch = 0;
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('message', event => {
  if (typeof event.data?.purge !== 'string') return;
  epoch++;
  event.waitUntil(caches.delete(prefix + event.data.purge));
});

function classify(request, url) {
  if (request.method !== 'GET' || url.origin !== self.location.origin || request.mode === 'navigate' ||
      request.cache === 'no-store' || request.cache === 'reload' || url.searchParams.has('download') ||
      ['range', 'if-range', 'if-match', 'if-none-match', 'if-modified-since', 'if-unmodified-since']
        .some(name => request.headers.has(name))) return;
  const path = url.pathname;
  if (/^\/api\/(?:folders\/[^/]+\/files\/[^/]+\/thumbnail|drive\/mounts\/[^/]+\/books\/[^/]+\/cover)$/.test(path)) return 'image';
  if (/^\/api\/(?:folders\/[^/]+\/files\/[^/]+|book-sharing\/books\/[^/]+\/pdf|drive\/mounts\/[^/]+\/pdf\/[^/]+)$/.test(path)) return 'pdf';
  if (/^\/api\/(?:folders(?:\/recent-books|\/[^/]+\/files)?|(?:viewer-state|outlines)\/[^/]+\/[^/]+|covers|tags(?:\/.*)?|tag-folders|favorites(?:\/.*)?|book-sharing)\/?$/.test(path)) return 'list';
}

async function store(cache, key, response, kind, generation) {
  if (generation !== epoch) return;
  await cache.put(key, response);
  const keys = (await cache.keys()).filter(request => new URL(request.url).pathname.startsWith('/__pdfit_read/' + kind + '/'));
  await Promise.all(keys.slice(0, Math.max(0, keys.length - budgets[kind].count)).map(old => cache.delete(old)));
}

async function validated(event, account, kind) {
  const request = event.request;
  const generation = epoch;
  const headers = new Headers(request.headers);
  const hint = headers.get('X-Pdfit-Validator');
  headers.delete('X-Pdfit-Validator');
  // Explicit conditions are handled here. A browser must not merge a 304
  // with a different HTTP cache entry before we check the validator.
  headers.set('Cache-Control', 'max-age=0');
  const send = tag => {
    const outgoing = new Headers(headers);
    if (tag) outgoing.set('If-None-Match', tag);
    return fetch(new Request(request, { headers: outgoing, cache: tag ? 'no-store' : 'default', mode: 'same-origin', redirect: 'error' }));
  };
  const lookup = (async () => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(request.url));
    const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const key = new URL('/__pdfit_read/' + kind + '/' + id, self.location.origin).href;
    const cache = await caches.open(prefix + account);
    return { key, cache, entry: await cache.match(key) };
  })().catch(() => ({}));
  const tag = hint && validTag.test(hint) ? hint : (await lookup).entry?.headers.get('ETag');
  let response = await send(tag);
  const { cache, key, entry } = await lookup;
  if (response.status === 304) {
    if (generation === epoch && tag && entry?.headers.get('ETag') === tag && response.headers.get('ETag') === tag) {
      if (kind !== 'pdf' || !entry.headers.has('X-Pdfit-Cache')) return entry;
      const validatedHeaders = new Headers(entry.headers);
      validatedHeaders.delete('X-Pdfit-Cache');
      return new Response(entry.body, { headers: validatedHeaders });
    }
    // The browser may evict bytes independently from the validator hints.
    response = await send();
  }
  if (!cache || generation !== epoch) return response;
  const size = Number(response.headers.get('Content-Length'));
  const type = response.headers.get('Content-Type') || '';
  const expected = kind === 'pdf' ? 'application/pdf' : kind === 'image' ? 'image/' : 'application/json';
  if (response.status === 200 && type.startsWith(expected) && size > 0 && size <= budgets[kind].bytes &&
      validTag.test(response.headers.get('ETag') || '') && response.headers.get('Cache-Control')?.includes('must-revalidate')) {
    event.waitUntil(store(cache, key, response.clone(), kind, generation).catch(() => {}));
  } else if (entry && [200, 401, 403, 404, 409, 410].includes(response.status)) {
    event.waitUntil(cache.delete(key).catch(() => {}));
  }
  return response;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  const kind = classify(request, url);
  if (!kind) return;
  const account = request.headers.get('X-Pdfit-Account') || url.searchParams.get('pdfitAccount');
  if (!account || !/^[a-z0-9_-]{1,128}$/i.test(account)) return;
  event.respondWith(validated(event, account, kind));
});
