import { createHash } from 'node:crypto';
import { bookIndexDestination, bookIndexTermKey, parseBookIndex, type BookIndex, type StoredBookIndex } from '../../common/protocol/book-index/index.js';
import type { BookBotBook } from '../../common/protocol/book-bot/index.js';
import type { BookBotEdit } from '../../common/protocol/book-bot/edit.js';
import { parseBookOutlineEntries } from '../../common/protocol/outlines/index.js';
import { mergeIndexEntries } from '../../common/protocol/book-index/parseOcrIndex.js';
import type { MetadataStore } from '../../shared/index.js';
import type { OcrService, PageOcrResult } from '../ocr/ocrService.js';

export type PreparedBookBotEdit = {
  change: BookBotEdit;
  fileRevision: string;
  expected: string | null;
  target: string | null;
};

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const outlineDigest = (entries: unknown) => digest(parseBookOutlineEntries(entries, { allowEmpty: true }));
const indexDigest = (index: BookIndex) => digest(parseBookIndex(index));

function changedIndex(change: Extract<BookBotEdit, { kind: 'index' | 'index-import' }>, stored: StoredBookIndex | null) {
  const old = stored?.index ?? { firstPdfPage: 1, entries: [] };
  const current = change.firstPdfPage && change.firstPdfPage !== old.firstPdfPage
    ? { firstPdfPage: change.firstPdfPage, entries: old.entries } : old;
  if (change.kind === 'index-import') {
    const merged = mergeIndexEntries(current.entries, change.entries);
    return merged.review.length ? null : parseBookIndex({ ...current, entries: merged.entries });
  }
  const key = bookIndexTermKey(change.previousTerm ?? change.term);
  const entries = [...current.entries];
  const index = entries.findIndex(({ term }) => bookIndexTermKey(term) === key);
  if (change.previousTerm && index < 0) return null;
  if (change.pages === null) {
    if (index < 0) return null;
    entries.splice(index, 1);
  } else {
    const entry = { term: change.term, pages: change.pages };
    entries.splice(index < 0 ? entries.length : index, index < 0 ? 0 : 1, entry);
  }
  return parseBookIndex({ ...current, entries });
}

function changedText(change: Extract<BookBotEdit, { kind: 'ocr' }>, before: string) {
  if (change.match === undefined) return change.text;
  const start = before.indexOf(change.match);
  if (start < 0 || before.indexOf(change.match, start + 1) >= 0) return null;
  return before.slice(0, start) + change.text + before.slice(start + change.match.length);
}

// See docs/book-bot.md#editing-from-chat.
export function createBookBotEdits(metadata: MetadataStore, ocr: OcrService | undefined) {
  const getOutline = metadata.getBookOutline?.bind(metadata);
  const setOutline = metadata.setBookOutline?.bind(metadata);
  const { bookIndex, bookComments } = metadata;
  const readOcr = (book: BookBotBook, page: number) => ocr?.getCachedPage(book.folder, book.filename, page - 1) ?? Promise.resolve(null);
  const outline = (book: BookBotBook) => getOutline?.(book.folder, book.filename) ?? Promise.resolve(null);
  const supports = {
    comment: !!(bookComments && ocr), outline: !!(getOutline && setOutline && ocr),
    index: !!(bookIndex && ocr), ocr: !!ocr,
  };

  return {
    supports,
    async prepare(book: BookBotBook, change: BookBotEdit, fileRevision: string, sourceOutline: unknown,
      pageCount: () => Promise<number>, pageOcr: (page: number) => Promise<PageOcrResult | null>): Promise<PreparedBookBotEdit | null> {
      const proposed = { change, fileRevision, expected: null, target: null };
      switch (change.kind) {
        case 'comment':
          return change.page <= await pageCount() ? proposed : null;
        case 'outline': {
          const lastPage = change.entries.length ? await pageCount() : 0;
          // Compare against stored metadata. A missing outline and an explicit deletion are distinct.
          return change.entries.every(({ page }) => page === null || page <= lastPage)
            ? { ...proposed, expected: outlineDigest(sourceOutline), target: outlineDigest(change.entries) } : null;
        }
        case 'index-import':
        case 'index': {
          const stored = await bookIndex?.read(book) ?? null;
          const next = changedIndex(change, stored);
          if (!next) return null;
          if (change.firstPdfPage !== undefined && change.firstPdfPage > await pageCount()) return null;
          if (change.kind === 'index' && change.pages) {
            const count = await pageCount();
            if (change.pages.some((page) => {
              const destination = bookIndexDestination(page, next.firstPdfPage, next.pageMap);
              return destination === null || destination < 1 || destination > count;
            })) return null;
          }
          return { ...proposed, expected: stored?.revision ?? null, target: indexDigest(next) };
        }
        case 'ocr': {
          const cached = await pageOcr(change.page);
          const next = cached?.revision ? changedText(change, cached.text) : null;
          return next !== null && next.length <= 1_000_000
            ? { ...proposed, expected: cached?.revision ?? null, target: digest(next) } : null;
        }
      }
    },
    async apply(book: BookBotBook, turnId: string, { change, expected, target }: PreparedBookBotEdit) {
      switch (change.kind) {
        case 'comment': {
          const saved = await bookComments?.createBookComment(book, { id: turnId, body: change.body, referencePages: [change.page] });
          return saved?.id === turnId && saved.body === change.body && saved.referencePages?.includes(change.page);
        }
        case 'outline': {
          const stored = outlineDigest(await outline(book));
          if (stored === target && (!change.generated || stored !== expected)) return true;
          if (stored !== expected || !setOutline) return false;
          await setOutline(book.folder, book.filename, change.entries, undefined, change.generated);
          return true;
        }
        case 'index-import':
        case 'index': {
          if (!bookIndex) return false;
          const stored = await bookIndex.read(book);
          if (stored && indexDigest(stored.index) === target) return true;
          if ((stored?.revision ?? null) !== expected) return false;
          const index = changedIndex(change, stored);
          return index && indexDigest(index) === target && !!await bookIndex.write(book, { index, expectedRevision: expected });
        }
        case 'ocr': {
          const cached = await readOcr(book, change.page);
          if (!ocr || !cached?.revision || !expected) return false;
          const next = cached.revision === expected ? changedText(change, cached.text) : cached.edited ? cached.text : null;
          if (next === null || digest(next) !== target) return false;
          await ocr.savePageText(book.folder, book.filename, change.page - 1, expected, next);
          return true;
        }
      }
    },
  };
}

export type BookBotEdits = ReturnType<typeof createBookBotEdits>;
