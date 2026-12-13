export const BOOK_SHARING_PATH = '/api/book-sharing';
export const SHARED_BOOKS_PAGE = '/shared-books';
export const sharingId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type ShareSource = { kind: 'book'; folder: string; filename: string } | { kind: 'tag'; tag: string };
export type ShareBooksRequest = ShareSource & { recipient: string };
export type ShareBooksResponse = { count: number };
export type SharedBookProgress = { page: number | null };
export type SharedBookProgressUpdate = { page: number };
export type SharedBook = { id: string; name: string; from: string };
export type SentBookShare = { id: string; name: string; recipient: string };
export type ShareCatalog = { folders: string[]; tags: string[] };
export type ShareFolderBooks = { books: string[] };
export type BookSharingState = { incoming: SharedBook[]; outgoing: SentBookShare[] };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\0');
}

export function parseShareBooks(value: unknown): ShareBooksRequest | null {
  if (!record(value) || typeof value.recipient !== 'string' || !sharingId.test(value.recipient)) return null;
  if (value.kind === 'book' && text(value.folder, 512) && text(value.filename, 255) && /\.pdf$/i.test(value.filename)) {
    return { kind: 'book', recipient: value.recipient, folder: value.folder, filename: value.filename };
  }
  if (value.kind === 'tag' && text(value.tag, 255)) return { kind: 'tag', recipient: value.recipient, tag: value.tag };
  return null;
}

const id = (value: unknown): value is string => typeof value === 'string' && sharingId.test(value);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');

export function parseBookSharingState(value: unknown): BookSharingState | null {
  if (!record(value) || !Array.isArray(value.incoming) || !Array.isArray(value.outgoing)) return null;
  const incoming: SharedBook[] = [];
  const outgoing: SentBookShare[] = [];
  for (const row of value.incoming) {
    if (!record(row) || !id(row.id) || typeof row.name !== 'string' || typeof row.from !== 'string') return null;
    incoming.push({ id: row.id, name: row.name, from: row.from });
  }
  for (const row of value.outgoing) {
    if (!record(row) || !id(row.id) || typeof row.name !== 'string' || !id(row.recipient)) return null;
    outgoing.push({ id: row.id, name: row.name, recipient: row.recipient });
  }
  return { incoming, outgoing };
}

export function parseSharedBook(value: unknown): SharedBook | null {
  if (!record(value) || !id(value.id) || typeof value.name !== 'string' || typeof value.from !== 'string') return null;
  return { id: value.id, name: value.name, from: value.from };
}

export function parseShareCatalog(value: unknown): ShareCatalog | null {
  return record(value) && strings(value.folders) && strings(value.tags) ? { folders: value.folders, tags: value.tags } : null;
}

export function parseShareFolderBooks(value: unknown): ShareFolderBooks | null {
  return record(value) && strings(value.books) ? { books: value.books } : null;
}

export function parseShareBooksResponse(value: unknown): ShareBooksResponse | null {
  return record(value) && typeof value.count === 'number' && Number.isSafeInteger(value.count) && value.count > 0
    ? { count: value.count } : null;
}

export function parseSharedBookProgress(value: unknown): SharedBookProgress | null {
  if (!record(value)) return null;
  if (value.page === null || (typeof value.page === 'number' && Number.isInteger(value.page) && value.page > 0 && value.page <= 2147483647)) {
    return { page: value.page };
  }
  return null;
}
