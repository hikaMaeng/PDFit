import { BOOK_COMMENT_LIMIT, isBookCommentReferencePage } from '../book-comments/index.js';
import { parseBookIndex, isBookIndexPage, type BookIndexEntry } from '../book-index/index.js';
import { parseBookOutlineEntries, type BookOutlineEntry } from '../outlines/index.js';
import type { BookmarkRect } from '../bookmarks/index.js';
import { isEditableTranslationMarkdown, parseTranslationLanguages, type TranslationLanguages } from '../page-translation/index.js';
import { parseStoredViewerOperation, type ViewerOperation } from './operation.js';

export type BookBotEdit =
  | { kind: 'comment'; page: number; body: string; attachPageImage?: true; imageRect?: BookmarkRect }
  | { kind: 'clip'; page: number; rect: BookmarkRect; borderColor: string; comment?: string; fillColor?: string; fillOpacity?: number }
  | { kind: 'translation'; page: number; languages: TranslationLanguages; markdown: string }
  | { kind: 'operation'; operation: ViewerOperation }
  | { kind: 'outline'; entries: BookOutlineEntry[]; generated?: true }
  | { kind: 'index'; term: string; pages: number[] | null; firstPdfPage?: number; previousTerm?: string }
  | { kind: 'index-import'; entries: BookIndexEntry[]; firstPdfPage?: number }
  | { kind: 'index-reset' }
  | { kind: 'ocr'; page: number; text: string; match?: string };

export type BookBotEditCard = { change: BookBotEdit; applied?: boolean; savePending?: boolean; viewerRevision?: string };

export function parseBookBotRegion(value: unknown): BookmarkRect | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 4) return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number' ||
    ![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
    x + width <= x || y + height <= y || x + width > 1 + Number.EPSILON || y + height > 1 + Number.EPSILON) return null;
  return { x, y, width, height };
}

const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const isComment = (value: unknown): value is string => typeof value === 'string' && value.length <= BOOK_COMMENT_LIMIT && !value.includes('\0');

export function parseBookBotEdit(value: unknown): BookBotEdit | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { kind, page, body, entries, generated, term, pages, firstPdfPage, previousTerm, text, match,
    attachPageImage, imageRect, rect, comment, borderColor, fillColor, fillOpacity, languages, markdown } = value as Record<string, unknown>;
  if (kind === 'operation') {
    const operation = parseStoredViewerOperation((value as Record<string, unknown>).operation);
    return operation ? { kind, operation } : null;
  }
  if (kind === 'comment' && isBookCommentReferencePage(page) && isComment(body) &&
    (attachPageImage === undefined || attachPageImage === true) && (body.trim() || attachPageImage)) {
    const region = imageRect === undefined ? undefined : parseBookBotRegion(imageRect);
    if (region === null || (region && !attachPageImage)) return null;
    return { kind, page, body, ...(attachPageImage && { attachPageImage, imageRect: region }) };
  }
  if (kind === 'clip' && isBookCommentReferencePage(page) && isColor(borderColor) &&
    (comment === undefined || isComment(comment)) && (fillColor === undefined || isColor(fillColor)) &&
    (fillOpacity === undefined || typeof fillOpacity === 'number' && fillOpacity >= 0 && fillOpacity <= 1)) {
    const region = parseBookBotRegion(rect);
    if (region) return { kind, page, rect: region, borderColor, comment, fillColor, fillOpacity };
  }
  if (kind === 'translation' && isBookCommentReferencePage(page) && isEditableTranslationMarkdown(markdown) &&
    markdown.length <= 48_000) {
    const pair = parseTranslationLanguages(languages);
    if (pair) return { kind, page, languages: pair, markdown };
  }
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
  if (kind === 'index-reset' && Object.keys(value).length === 1) return { kind };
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
