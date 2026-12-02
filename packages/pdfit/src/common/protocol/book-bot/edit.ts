import { BOOK_COMMENT_LIMIT, isBookCommentReferencePage } from '../book-comments/index.js';
import { parseBookIndex, isBookIndexPage, type BookIndexEntry } from '../book-index/index.js';
import { parseBookOutlineEntries, type BookOutlineEntry } from '../outlines/index.js';

export type BookBotEdit =
  | { kind: 'comment'; page: number; body: string }
  | { kind: 'outline'; entries: BookOutlineEntry[]; generated?: true }
  | { kind: 'index'; term: string; pages: number[] | null; firstPdfPage?: number; previousTerm?: string }
  | { kind: 'index-import'; entries: BookIndexEntry[]; firstPdfPage?: number }
  | { kind: 'ocr'; page: number; text: string; match?: string };

export type BookBotEditCard = { change: BookBotEdit; applied?: boolean; savePending?: boolean };

export function parseBookBotEdit(value: unknown): BookBotEdit | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { kind, page, body, entries, generated, term, pages, firstPdfPage, previousTerm, text, match } = value as Record<string, unknown>;
  if (kind === 'comment' && isBookCommentReferencePage(page) && typeof body === 'string' &&
    body.trim() && body.length <= BOOK_COMMENT_LIMIT && !body.includes('\0')) return { kind, page, body };
  if (kind === 'outline') {
    const parsed = parseBookOutlineEntries(entries, { allowEmpty: true });
    return parsed?.every((entry) => entry.title.trim() && !entry.title.includes('\0')) &&
      (generated === undefined || generated === true && parsed.length > 0)
      ? { kind, entries: parsed, ...(generated === true && { generated }) } : null;
  }
  if (kind === 'index-import' && (firstPdfPage === undefined || isBookIndexPage(firstPdfPage))) {
    const parsed = parseBookIndex({ entries, firstPdfPage: firstPdfPage ?? 1 });
    return parsed && (parsed.entries.length || firstPdfPage) ? { kind, entries: parsed.entries, firstPdfPage } : null;
  }
  if (kind === 'index' && (firstPdfPage === undefined || isBookIndexPage(firstPdfPage)) &&
    (previousTerm === undefined || typeof previousTerm === 'string' && !!previousTerm.trim() && previousTerm.length <= 250)) {
    // Validate a deletion's term with the same rules as an insertion.
    const entry = parseBookIndex({ firstPdfPage: 1, entries: [{ term, pages: pages === null ? [1] : pages }] })?.entries[0];
    return entry ? { kind, term: entry.term, pages: pages === null ? null : entry.pages, firstPdfPage, previousTerm } : null;
  }
  if (kind === 'ocr' && isBookCommentReferencePage(page) && typeof text === 'string' &&
    text.length <= 24_000 && !text.includes('\0') && (match === undefined ||
    (typeof match === 'string' && match.length > 0 && match.length <= 12_000 && !match.includes('\0')))) {
    return { kind, page, text, match };
  }
  return null;
}
