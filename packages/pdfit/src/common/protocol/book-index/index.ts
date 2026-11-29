export const BOOK_INDEX_PATH = '/api/book-index';
export const BOOK_INDEX_ROUTE = '/:folder/:filename';
export const BOOK_INDEX_WRITE_METHOD = 'put';
export const BOOK_INDEX_MAX_TERM_LENGTH = 250;
export const BOOK_INDEX_MAX_ENTRIES = 5000;
export const BOOK_INDEX_MAX_PAGES_PER_TERM = 500;
export const BOOK_INDEX_MAX_PAGE = 999_999;

export type IndexBook = { folder: string; filename: string; driveFileId?: string };
export type BookIndexEntry = { term: string; pages: number[] };
export type BookIndex = { firstPdfPage: number; entries: BookIndexEntry[] };
export type StoredBookIndex = { index: BookIndex; revision: string };
export type BookIndexReadResponse = { stored: StoredBookIndex | null };
export type BookIndexWriteRequest = { index: BookIndex; expectedRevision: string | null };
export type BookIndexWriteResponse = { stored: StoredBookIndex };

export interface BookIndexStore {
  read(book: IndexBook): Promise<StoredBookIndex | null>;
  write(book: IndexBook, request: BookIndexWriteRequest): Promise<StoredBookIndex | null>;
}

const revisionPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function isBookIndexPage(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= BOOK_INDEX_MAX_PAGE;
}

export function bookIndexTermKey(term: string): string {
  return term.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function parseBookIndex(value: unknown): BookIndex | null {
  if (!isRecord(value) || !isBookIndexPage(value.firstPdfPage) ||
    !Array.isArray(value.entries) || value.entries.length > BOOK_INDEX_MAX_ENTRIES) return null;
  const entries: BookIndexEntry[] = [];
  const terms = new Set<string>();
  for (const entry of value.entries) {
    if (!isRecord(entry) || typeof entry.term !== 'string' || !entry.term.trim() ||
      entry.term.length > BOOK_INDEX_MAX_TERM_LENGTH || /[\u0000-\u001f]/u.test(entry.term) ||
      !Array.isArray(entry.pages) || !entry.pages.length || entry.pages.length > BOOK_INDEX_MAX_PAGES_PER_TERM ||
      !entry.pages.every(isBookIndexPage)) return null;
    const key = bookIndexTermKey(entry.term);
    if (terms.has(key)) return null;
    terms.add(key);
    entries.push({ term: entry.term.trim(), pages: [...new Set<number>(entry.pages)].sort((a, b) => a - b) });
  }
  return { firstPdfPage: value.firstPdfPage, entries };
}

export function parseBookIndexReadResponse(value: unknown): BookIndexReadResponse | null {
  if (!isRecord(value)) return null;
  if (value.stored === null) return { stored: null };
  return parseBookIndexWriteResponse(value);
}

export function parseBookIndexWriteResponse(value: unknown): BookIndexWriteResponse | null {
  if (!isRecord(value) || !isRecord(value.stored) ||
    typeof value.stored.revision !== 'string' || !revisionPattern.test(value.stored.revision)) return null;
  const index = parseBookIndex(value.stored.index);
  return index ? { stored: { index, revision: value.stored.revision } } : null;
}

export function parseBookIndexWriteRequest(value: unknown): BookIndexWriteRequest | null {
  if (!isRecord(value) || (value.expectedRevision !== null &&
    (typeof value.expectedRevision !== 'string' || !revisionPattern.test(value.expectedRevision)))) return null;
  const index = parseBookIndex(value.index);
  return index ? { index, expectedRevision: value.expectedRevision } : null;
}

export function bookIndexUrl({ folder, filename, driveFileId }: IndexBook): string {
  const path = `${BOOK_INDEX_PATH}/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}`;
  return driveFileId ? `${path}?driveFileId=${encodeURIComponent(driveFileId)}` : path;
}
