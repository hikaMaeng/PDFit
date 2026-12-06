import { BOOKSTORES, type Bookstore, type BookstoreMatches } from '../../common/protocol/bookstore-links/index.js';
import { bookTitleFromFilename } from '../services/tagSuggestion.js';
import { defineTask } from '../tasks/taskProtocol.js';
import { kyoboBookCandidates, normalizedBookTitle, yes24BookCandidates } from './searchResults.js';

export interface BookstoreLookup {
  filename: string;
  matches: BookstoreMatches | null;
}

export async function findBookstoreLink(store: Bookstore, title: string, request: typeof fetch = fetch): Promise<string | null> {
  const normalized = normalizedBookTitle(title);
  if (!normalized) return null;
  const search = store === 'yes24'
    ? new URL('https://www.yes24.com/product/search?domain=ALL')
    : new URL('https://search.kyobobook.co.kr/search');
  search.searchParams.set(store === 'yes24' ? 'query' : 'keyword', title);
  const response = await request(search, { signal: AbortSignal.timeout(8_000), redirect: 'error' });
  if (!response.ok) throw new Error(`${store} returned HTTP ${response.status}`);
  const html = await response.text();
  const candidates = store === 'yes24'
    ? yes24BookCandidates(html).map(({ itemId, title }) => ({ title, url: `https://www.yes24.com/product/goods/${itemId}` }))
    : kyoboBookCandidates(html);
  const noResults = store === 'yes24'
    ? /대한 검색결과가 없습니다\./.test(html)
    : /id="search_result_count_text"[^>]*>\s*상품 검색 결과가 없습니다\./.test(html);
  if (!candidates.length && !noResults) throw new Error(`${store} search results could not be read`);
  return candidates.find((candidate) => normalizedBookTitle(candidate.title) === normalized)?.url ?? null;
}

export default defineTask<BookstoreLookup, BookstoreMatches | null>({
  async run({ filename, matches }) {
    if (!matches) return null;
    const title = bookTitleFromFilename(filename);
    const updates: BookstoreMatches = {};
    for (const store of BOOKSTORES) {
      if (matches[store] !== undefined) continue;
      try {
        updates[store] = await findBookstoreLink(store, title);
      } catch {
        // Failed requests remain unresolved and are eligible for a later attempt.
      }
    }
    return updates;
  },
});
