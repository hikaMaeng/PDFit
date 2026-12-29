import type { PdfPageEditChange } from '../../common/protocol/pdf-page-edit/index.js';
import type { BookRecord } from '../../shared/index.js';

export type PageEditBook = Pick<BookRecord, 'folder' | 'filename'>;
export type PageEditSource = { revision: string; identity?: string; size: number; modifiedAt: string; cacheStamp: string };
export type PageEditJournalEntry = {
  book: PageEditBook;
  previous: PageEditSource;
  viewerRevision?: string;
  nextRevision?: string;
  change: PdfPageEditChange;
  staged: string;
  digest: string;
  viewerHost?: string;
};

export interface PageEditJournal {
  pending(book: PageEditBook): Promise<PageEditJournalEntry | null>;
  list(): Promise<PageEditJournalEntry[]>;
  begin(entry: PageEditJournalEntry): Promise<void>;
  discard(entry: PageEditJournalEntry): Promise<void>;
  complete(entry: PageEditJournalEntry, published: PageEditSource): Promise<void>;
  requiresRevision(book: PageEditBook): Promise<boolean>;
  cleanAssets(): Promise<void>;
}
