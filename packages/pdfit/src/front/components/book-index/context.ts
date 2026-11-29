import { createContext } from 'react';
import type { IndexBook } from '../../../common/protocol/book-index/index.js';

export const ViewerIndexBookContext = createContext<(IndexBook & { pageRevision?: string | null }) | null>(null);
