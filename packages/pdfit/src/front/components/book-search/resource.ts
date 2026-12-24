import type { BookSearchScope } from '../../../common/protocol/search/index.js';
import type { PdfitMessageKey } from '../../i18n/messages.js';

export type SearchTab = BookSearchScope | 'semantic';

export const BOOK_SEARCH = {
  button: 'searchButton',
  title: 'viewer.search.title.text',
  query: 'viewer.search.query.label',
  tabs: {
    outline: 'searchScopeOutline',
    'page-ocr': 'searchScopePageOcr',
    'clip-ocr': 'searchScopeClipOcr',
    'clip-memo': 'searchScopeClipMemo',
    'book-comment': 'bookComments',
    semantic: 'semanticSearch',
  } as const satisfies Record<SearchTab, PdfitMessageKey>,
} as const;
