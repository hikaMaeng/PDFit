export const SEARCH_PATH = '/api/search';
export const BOOK_CONTENT_SEARCH_SEGMENT = '/book-content';

export const CONTENT_SEARCH_SCOPES = ['outline', 'page-ocr', 'clip-ocr', 'clip-memo'] as const;
export type ContentSearchScope = typeof CONTENT_SEARCH_SCOPES[number];

export const BOOK_SEARCH_SCOPES = [...CONTENT_SEARCH_SCOPES, 'book-comment', 'bot-session'] as const;
export type BookSearchScope = typeof BOOK_SEARCH_SCOPES[number];
export type SearchBook = { folder: string; filename: string };
export const SEARCH_QUERY_MAX_LENGTH = 200;

export function isContentSearchScope(value: unknown): value is ContentSearchScope {
  return CONTENT_SEARCH_SCOPES.some((scope) => scope === value);
}

export function isBookSearchScope(value: unknown): value is BookSearchScope {
  return BOOK_SEARCH_SCOPES.some((scope) => scope === value);
}

export interface ContentSearchHit {
  /** Outline key, page index, or record UUID. Unique within a book and scope. */
  id: string;
  folder: string;
  filename: string;
  page: number | null;
  snippet: string;
  title?: string | null;
}

export interface ContentSearchResult {
  hits: ContentSearchHit[];
  hasMore: boolean;
}

export function parseContentSearchResult(value: unknown): ContentSearchResult {
  const result = value as Partial<ContentSearchResult> | null;
  if (!result || typeof result.hasMore !== 'boolean' || !Array.isArray(result.hits) || !result.hits.every(
    (hit) => hit && typeof hit.id === 'string' && typeof hit.folder === 'string' && typeof hit.filename === 'string' &&
      typeof hit.snippet === 'string' && (hit.page === null || Number.isInteger(hit.page)) &&
      (hit.title === undefined || hit.title === null || typeof hit.title === 'string'),
  )) throw new Error('Invalid content search response');
  return { hits: result.hits, hasMore: result.hasMore };
}
