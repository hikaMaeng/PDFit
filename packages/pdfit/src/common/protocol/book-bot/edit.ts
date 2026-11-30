import { BOOK_COMMENT_LIMIT, isBookCommentReferencePage } from '../book-comments/index.js';
import { parseBookIndex, isBookIndexPage } from '../book-index/index.js';
import { parseBookOutlineEntries, type BookOutlineEntry } from '../outlines/index.js';

export type BookBotEdit =
  | { kind: 'comment'; page: number; body: string }
  | { kind: 'outline'; entries: BookOutlineEntry[] }
  | { kind: 'index'; term: string; pages: number[] | null; firstPdfPage?: number }
  | { kind: 'ocr'; page: number; text: string; match?: string };

export type BookBotEditCard = { change: BookBotEdit; applied?: boolean };

export function parseBookBotEdit(value: unknown): BookBotEdit | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { kind, page, body, entries, term, pages, firstPdfPage, text, match } = value as Record<string, unknown>;
  if (kind === 'comment' && isBookCommentReferencePage(page) && typeof body === 'string' &&
    body.trim() && body.length <= BOOK_COMMENT_LIMIT && !body.includes('\0')) return { kind, page, body };
  if (kind === 'outline') {
    const parsed = parseBookOutlineEntries(entries, { allowEmpty: true });
    return parsed?.every((entry) => entry.title.trim() && !entry.title.includes('\0')) ? { kind, entries: parsed } : null;
  }
  if (kind === 'index' && (firstPdfPage === undefined || isBookIndexPage(firstPdfPage))) {
    // Validate a deletion's term with the same rules as an insertion.
    const entry = parseBookIndex({ firstPdfPage: 1, entries: [{ term, pages: pages === null ? [1] : pages }] })?.entries[0];
    return entry ? { kind, term: entry.term, pages: pages === null ? null : entry.pages, firstPdfPage } : null;
  }
  if (kind === 'ocr' && isBookCommentReferencePage(page) && typeof text === 'string' &&
    text.length <= 24_000 && !text.includes('\0') && (match === undefined ||
    (typeof match === 'string' && match.length > 0 && match.length <= 12_000 && !match.includes('\0')))) {
    return { kind, page, text, match };
  }
  return null;
}
