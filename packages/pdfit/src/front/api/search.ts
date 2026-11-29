import { uiText } from '../i18n/uiText.js';
import { searchCachedBooksByTitle } from '../cache/metadataCache.js';
import type { BookRef } from './tags.js';
import { BOOK_CONTENT_SEARCH_SEGMENT, SEARCH_PATH, parseContentSearchResult, type BookSearchScope, type ContentSearchResult,
  type ContentSearchScope, type SearchBook } from '../../common/protocol/search/index.js';
import { SEMANTIC_BOOK_SEARCH_PATH, SEMANTIC_SEARCH_PATH, parseSemanticSearchResult, type SemanticSearchResult } from '../../common/protocol/embedding-search/index.js';

export interface BookSearchResult {
  query: string;
  /** 일치한 전체 권수. `books`는 서버 상한(기본 500)에서 잘릴 수 있다. */
  total: number;
  books: BookRef[];
}

export const searchApi = {
  /**
   * 책 제목 부분 문자열 검색. Pro는 하이드레이트된 브라우저 메타데이터 DB, 로컬 런타임은 서버 PostgreSQL을 조회한다.
   * 파일 시스템은 조회하지 않는다.
   */
  booksByTitle: async (query: string, signal?: AbortSignal): Promise<BookSearchResult> => {
    const trimmed = query.trim();
    if (!trimmed) return { query: '', total: 0, books: [] };
    const cached = await searchCachedBooksByTitle(trimmed);
    if (cached) return { query: trimmed, total: cached.total, books: cached.books };
    signal?.throwIfAborted();
    const response = await fetch(`${SEARCH_PATH}/books?q=${encodeURIComponent(trimmed)}`, { signal });
    const data = await response.json().catch(() => ({})) as Partial<BookSearchResult> & { error?: string };
    if (!response.ok) throw new Error(data.error ?? uiText("요청 실패"));
    return { query: trimmed, total: data.total ?? 0, books: data.books ?? [] };
  },
  content: async (scope: ContentSearchScope, query: string, signal: AbortSignal): Promise<ContentSearchResult> => {
    const response = await fetch(`${SEARCH_PATH}/content/${scope}?${new URLSearchParams({ q: query })}`, { signal });
    if (!response.ok) throw new Error(`Search failed (${response.status})`);
    return parseContentSearchResult(await response.json());
  },
  bookContent: async (book: SearchBook, scope: BookSearchScope, query: string, signal: AbortSignal): Promise<ContentSearchResult> => {
    const params = new URLSearchParams({ folder: book.folder, filename: book.filename, q: query });
    const response = await fetch(`${SEARCH_PATH}${BOOK_CONTENT_SEARCH_SEGMENT}/${scope}?${params}`, { signal });
    if (!response.ok) throw new Error(`Book search failed (${response.status})`);
    return parseContentSearchResult(await response.json());
  },
  bookSemantic: async (book: SearchBook, query: string, signal: AbortSignal): Promise<SemanticSearchResult> => {
    const response = await fetch(SEMANTIC_SEARCH_PATH + SEMANTIC_BOOK_SEARCH_PATH, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ book, q: query }),
    });
    if (!response.ok) throw new Error(`Book semantic search failed (${response.status})`);
    return parseSemanticSearchResult(await response.json());
  },
};
