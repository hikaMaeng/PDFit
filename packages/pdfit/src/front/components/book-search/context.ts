import { createContext } from 'react';
import type { SearchBook } from '../../../common/protocol/search/index.js';

export const ViewerBookSearchContext = createContext<{
  book: SearchBook;
  openBotSession?: (id: string) => boolean;
} | null>(null);
