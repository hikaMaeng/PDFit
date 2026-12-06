export const BOOKSTORE_LINKS_PATH = '/api/bookstore-links';
export const BOOKSTORES = ['yes24', 'kyobo'] as const;
export type Bookstore = typeof BOOKSTORES[number];

export interface BookstoreBook {
  folder: string;
  filename: string;
}

export type BookstoreMatches = Partial<Record<Bookstore, string | null>>;

export interface BookstoreLinksResponse {
  // Omitted means unresolved. Null means the search completed without a match.
  matches: BookstoreMatches;
  polling: boolean;
  cleared: Bookstore[];
}

export type UpdateBookstoreLinksRequest = BookstoreMatches;

export function bookstoreLinksUrl(book: BookstoreBook): string {
  return `${BOOKSTORE_LINKS_PATH}?${new URLSearchParams({ folder: book.folder, filename: book.filename })}`;
}

export function isBookstoreProductUrl(store: Bookstore, url: unknown): url is string {
  if (typeof url !== 'string') return false;
  return store === 'yes24'
    ? /^https:\/\/www\.yes24\.com\/product\/goods\/\d+$/.test(url)
    : /^https:\/\/(?:product\.kyobobook\.co\.kr\/detail\/S\d+|ebook-product\.kyobobook\.co\.kr\/dig\/epd\/ebook\/E\d+)$/.test(url);
}

export function normalizeBookstoreProductUrl(store: Bookstore, value: string): string | undefined {
  if (value.length > 2048) return undefined;
  let url: URL;
  try { url = new URL(value.trim()); } catch { return undefined; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined;
  const host = url.hostname;
  if (store === 'yes24' && ['yes24.com', 'www.yes24.com', 'm.yes24.com'].includes(host)) {
    const id = /^\/(?:product\/goods|goods\/detail)\/(\d+)\/?$/i.exec(url.pathname)?.[1];
    return id ? `https://www.yes24.com/product/goods/${id}` : undefined;
  }
  const canonical = `${url.origin}${url.pathname.replace(/\/$/, '')}`;
  return isBookstoreProductUrl(store, canonical) ? canonical : undefined;
}

export function parseBookstoreLinkChanges(value: unknown): UpdateBookstoreLinksRequest | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const changes: UpdateBookstoreLinksRequest = {};
  for (const [key, link] of Object.entries(value)) {
    if (key !== 'yes24' && key !== 'kyobo') return undefined;
    if (link === null) { changes[key] = null; continue; }
    if (typeof link !== 'string') return undefined;
    const url = normalizeBookstoreProductUrl(key, link);
    if (!url) return undefined;
    changes[key] = url;
  }
  return Object.keys(changes).length > 0 ? changes : undefined;
}

export function parseBookstoreLinks(value: unknown): BookstoreLinksResponse | undefined {
  if (!value || typeof value !== 'object' || !('matches' in value) || !('polling' in value)
      || typeof value.polling !== 'boolean' || !value.matches || typeof value.matches !== 'object'
      || !('cleared' in value) || !Array.isArray(value.cleared)
      || value.cleared.some((store) => store !== 'yes24' && store !== 'kyobo')) return undefined;
  const matches: BookstoreMatches = {};
  for (const store of BOOKSTORES) {
    const link = (value.matches as Record<string, unknown>)[store];
    if (link === undefined) continue;
    if (link !== null && !isBookstoreProductUrl(store, link)) return undefined;
    matches[store] = link;
  }
  return { matches, polling: value.polling, cleared: value.cleared };
}
