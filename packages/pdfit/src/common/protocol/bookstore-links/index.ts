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
}

export function bookstoreLinksUrl(book: BookstoreBook): string {
  return `${BOOKSTORE_LINKS_PATH}?${new URLSearchParams({ folder: book.folder, filename: book.filename })}`;
}

export function isBookstoreProductUrl(store: Bookstore, url: unknown): url is string {
  if (typeof url !== 'string') return false;
  return store === 'yes24'
    ? /^https:\/\/www\.yes24\.com\/product\/goods\/\d+$/.test(url)
    : /^https:\/\/(?:product\.kyobobook\.co\.kr\/detail\/S\d+|ebook-product\.kyobobook\.co\.kr\/dig\/epd\/ebook\/E\d+)$/.test(url);
}

export function parseBookstoreLinks(value: unknown): BookstoreLinksResponse | undefined {
  if (!value || typeof value !== 'object' || !('matches' in value) || !('polling' in value)
      || typeof value.polling !== 'boolean' || !value.matches || typeof value.matches !== 'object') return undefined;
  const matches: BookstoreMatches = {};
  for (const store of BOOKSTORES) {
    const link = (value.matches as Record<string, unknown>)[store];
    if (link === undefined) continue;
    if (link !== null && !isBookstoreProductUrl(store, link)) return undefined;
    matches[store] = link;
  }
  return { matches, polling: value.polling };
}
