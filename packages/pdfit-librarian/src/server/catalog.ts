/**
 * What the librarian reads about the whole shelf. The app implements it on the account's database,
 * so this package does not know the library schema. Local library books only; Drive books are reached
 * through the drive actions.
 */
import type { LibrarianBook } from '../common/protocol/librarian/index.js';

export type ShelfSummary = {
  books: number;
  untagged: number;
  tags: number;
  folders: { name: string; books: number }[];
  tagFolders: { name: string; tags: string[] }[];
};

export type ShelfStatus = ShelfSummary & {
  withoutOutline: number;
  withoutOcr: number;
  /** Books whose page text is indexed for meaning search, or null where meaning search was never set up. */
  withEmbeddings: number | null;
  duplicateGroups: number;
  /** Files with the same byte size or the same title: candidates, not proven duplicates. */
  duplicates: { reason: 'size' | 'title'; books: { folder: string; filename: string; size: number }[] }[];
};

export type ShelfQuery = {
  folder?: string;
  tag?: string;
  untagged?: boolean;
  title?: string;
  reading?: 'unread' | 'reading' | 'finished';
  registeredSince?: string;
  without?: 'outline' | 'ocr';
  sort?: 'title' | 'recent';
  offset?: number;
  limit?: number;
};

export type ShelfBook = {
  folder: string;
  filename: string;
  size: number;
  registeredAt: string;
  tags: string[];
  favorite: boolean;
  page?: number;
  pageCount?: number;
  outlineEntries: number;
  ocrPages: number;
};

export type ShelfCard = ShelfBook & { outline: { title: string; page: number | null }[] };
export type TopicHit = { folder: string; filename: string; source: 'title' | 'outline' | 'page' | 'tag' | 'meaning'; query: string; page?: number; text: string };
export type PageText = { page: number; text: string };

export interface LibrarianCatalog {
  summary(): Promise<ShelfSummary>;
  status(): Promise<ShelfStatus>;
  select(query: ShelfQuery): Promise<{ total: number; books: ShelfBook[] }>;
  card(book: LibrarianBook): Promise<ShelfCard | null>;
  /** Title, stored outline, saved page text and tag matches. Meaning search is added by the caller. */
  topicHits(queries: string[]): Promise<TopicHit[]>;
  /** Saved OCR of the named pages first, then pages containing the terms, at most `limit`. */
  pages(book: LibrarianBook, wanted: { terms: string[]; pages: number[] }, limit: number): Promise<PageText[]>;
}
