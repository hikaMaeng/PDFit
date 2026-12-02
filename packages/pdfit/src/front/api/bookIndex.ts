import {
  BOOK_INDEX_WRITE_METHOD, bookIndexUrl, parseBookIndexReadResponse, parseBookIndexWriteResponse,
  type BookIndexWriteRequest, type IndexBook,
} from '../../common/protocol/book-index/index.js';
import { pageRevisionHeaders } from './pageRevision.js';
import { publishBookContentChange } from '../model/bookContentEvents.js';

export async function loadBookIndex(book: IndexBook) {
  const response = await fetch(bookIndexUrl(book), { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  if (response.status === 501) return { status: 'unsupported' } as const;
  if (!response.ok) throw new Error(`Book index load failed (${response.status})`);
  const result = parseBookIndexReadResponse(await response.json());
  if (!result) throw new Error('Invalid book index.');
  return { status: 'loaded', stored: result.stored } as const;
}

export async function saveBookIndex(book: IndexBook, body: BookIndexWriteRequest, revision?: string | null, origin?: string) {
  const response = await fetch(bookIndexUrl(book), {
    method: BOOK_INDEX_WRITE_METHOD.toUpperCase(),
    headers: { 'Content-Type': 'application/json', ...pageRevisionHeaders(revision) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 409) return { status: 'conflict' } as const;
  if (!response.ok) throw new Error(`Book index save failed (${response.status})`);
  const result = parseBookIndexWriteResponse(await response.json());
  if (!result) throw new Error('Invalid saved book index.');
  publishBookContentChange(book, 'index', origin);
  return { status: 'saved', stored: result.stored } as const;
}
