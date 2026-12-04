import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { EMPTY_BOOK_INDEX, bookIndexDestination, bookIndexTermKey, parseBookIndex, type BookIndex, type StoredBookIndex } from '../../common/protocol/book-index/index.js';
import type { BookBotBook } from '../../common/protocol/book-bot/index.js';
import { parseBookBotEdit, type BookBotEdit } from '../../common/protocol/book-bot/edit.js';
import { BOOK_COMMENT_IMAGE_BYTES } from '../../common/protocol/book-comments/index.js';
import type { BookmarkRect } from '../../common/protocol/bookmarks/index.js';
import type { TranslationInput, TranslationRequest } from '../../common/protocol/page-translation/index.js';
import { parseBookOutlineEntries } from '../../common/protocol/outlines/index.js';
import { mergeIndexEntries } from '../../common/protocol/book-index/parseOcrIndex.js';
import type { MetadataStore } from '../../shared/index.js';
import type { OcrService, PageOcrResult } from '../ocr/ocrService.js';
import { PageTranslationFailure, type PageTranslationService, type PageTranslationSnapshot } from '../page-translation/service.js';
import type { BookBotOperations, PreparedOperation } from './operations.js';

export type PreparedBookBotEdit = {
  change: BookBotEdit;
  fileRevision: string;
  expected: string | null;
  target: string | null;
  translation?: { input: TranslationInput; snapshot: PageTranslationSnapshot };
  operation?: PreparedOperation;
};

export async function renderBotPageAsset(ocr: OcrService, book: BookBotBook, page: number, selection?: BookmarkRect) {
  const source = await ocr.renderPageImage(book.folder, book.filename, page - 1);
  const { width, height, pageWidth, pageHeight } = source;
  const region = selection ?? { x: 0, y: 0, width: 1, height: 1 };
  const left = Math.min(width - 1, Math.floor(region.x * width));
  const top = Math.min(height - 1, Math.floor(region.y * height));
  const right = Math.min(width, Math.ceil((region.x + region.width) * width));
  const bottom = Math.min(height, Math.ceil((region.y + region.height) * height));
  const data = await sharp(Buffer.from(source.jpegBase64, 'base64')).extract({ left, top, width: right - left, height: bottom - top })
    .webp({ quality: 88 }).toBuffer();
  if (data.length > BOOK_COMMENT_IMAGE_BYTES) throw new Error('Page image exceeds the attachment limit');
  const rect = { x: region.x * pageWidth, y: region.y * pageHeight, width: region.width * pageWidth, height: region.height * pageHeight };
  return { data, rect };
}

export type BookBotEditAsset = Awaited<ReturnType<typeof renderBotPageAsset>>;

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const outlineDigest = (entries: unknown) => digest(parseBookOutlineEntries(entries, { allowEmpty: true }));
const indexDigest = (index: BookIndex) => digest(parseBookIndex(index));

function changedIndex(change: Extract<BookBotEdit, { kind: 'index' | 'index-import' }>, stored: StoredBookIndex | null) {
  const old = stored?.index ?? EMPTY_BOOK_INDEX;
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
export function createBookBotEdits(metadata: MetadataStore, ocr: OcrService | undefined, translation?: PageTranslationService,
  changed?: (book: BookBotBook, kind: 'clip' | 'comment') => void, operations?: BookBotOperations) {
  const getOutline = metadata.getBookOutline?.bind(metadata);
  const setOutline = metadata.setBookOutline?.bind(metadata);
  const { bookIndex, bookComments } = metadata;
  const readOcr = (book: BookBotBook, page: number) => ocr?.getCachedPage(book.folder, book.filename, page - 1) ?? Promise.resolve(null);
  const outline = (book: BookBotBook) => getOutline?.(book.folder, book.filename) ?? Promise.resolve(null);
  const supports = {
    comment: !!(bookComments && ocr), outline: !!(getOutline && setOutline && ocr),
    index: !!(bookIndex && ocr), 'index-reset': !!bookIndex, ocr: !!ocr, clip: !!ocr?.renderPageImage, translation: !!translation,
  };

  return {
    supports,
    async prepareTranslation(request: TranslationRequest, fileRevision: string): Promise<PreparedBookBotEdit> {
      const done = translation!.begin(request);
      if (!done) throw new PageTranslationFailure('busy');
      try {
        const { text, snapshot } = await translation!.source(request);
        const markdown = await translation!.generate(request, text);
        const change = parseBookBotEdit({ kind: 'translation', page: request.page, languages: request.languages, markdown });
        if (!change) throw new PageTranslationFailure('failed');
        return { change, fileRevision, expected: null, target: null, translation: { input: request.input, snapshot } };
      } finally { done(); }
    },
    async materialize(book: BookBotBook, edit: PreparedBookBotEdit): Promise<BookBotEditAsset | undefined> {
      const { change } = edit;
      if (change.kind === 'clip') return renderBotPageAsset(ocr!, book, change.page, change.rect);
      if (change.kind === 'comment' && change.attachPageImage) return renderBotPageAsset(ocr!, book, change.page, change.imageRect);
    },
    async prepare(book: BookBotBook, change: BookBotEdit, fileRevision: string, sourceOutline: unknown,
      pageCount: () => Promise<number>, pageOcr: (page: number) => Promise<PageOcrResult | null>): Promise<PreparedBookBotEdit | null> {
      const proposed = { change, fileRevision, expected: null, target: null };
      switch (change.kind) {
        case 'operation':
          return null;
        case 'clip':
        case 'comment':
          return change.page <= await pageCount() ? proposed : null;
        case 'translation':
          return null;
        case 'outline': {
          const lastPage = change.entries.length ? await pageCount() : 0;
          // Compare against stored metadata. A missing outline and an explicit deletion are distinct.
          return change.entries.every(({ page }) => page === null || page <= lastPage)
            ? { ...proposed, expected: outlineDigest(sourceOutline), target: outlineDigest(change.entries) } : null;
        }
        case 'index-reset':
        case 'index-import':
        case 'index': {
          const stored = await bookIndex?.read(book) ?? null;
          const next = change.kind === 'index-reset' ? EMPTY_BOOK_INDEX : changedIndex(change, stored);
          if (!next) return null;
          if (change.kind !== 'index-reset' && change.firstPdfPage !== undefined && change.firstPdfPage > await pageCount()) return null;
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
    async apply(book: BookBotBook, turnId: string, edit: PreparedBookBotEdit, asset?: BookBotEditAsset) {
      const { change, expected, target } = edit;
      switch (change.kind) {
        case 'operation':
          return !!(operations && edit.operation && await operations.apply(book, turnId, change.operation, edit.operation, edit.fileRevision));
        case 'comment': {
          if (!bookComments || (change.attachPageImage && !asset)) return false;
          const images = asset ? [{ id: turnId, name: `PDF ${change.page}.webp`, mimeType: 'image/webp' as const, data: asset.data }] : undefined;
          const saved = await bookComments.createBookComment(book, { id: turnId, body: change.body, referencePages: [change.page], images });
          if (saved?.id !== turnId || saved.body !== change.body || saved.referencePages?.length !== 1 ||
            saved.referencePages[0] !== change.page || (saved.images?.length ?? 0) !== (images?.length ?? 0)) return false;
          if (asset) {
            const stored = await bookComments.readBookCommentImage(book, turnId, turnId);
            if (stored?.mimeType !== 'image/webp' || !asset.data.equals(stored.data)) return false;
          }
          changed?.(book, 'comment');
          return true;
        }
        case 'clip': {
          if (!asset || !ocr) return false;
          const saved = await metadata.createBookmark(book.folder, book.filename, {
            operationId: turnId, pageIndex: change.page - 1, rect: asset.rect, borderColor: change.borderColor,
            fillColor: change.fillColor, fillOpacity: change.fillOpacity, comment: change.comment,
            imageMimeType: 'image/webp', imageBase64: asset.data.toString('base64'),
          });
          if (!saved.ocr) await ocr.enqueueBookmark(saved).catch(() => false);
          changed?.(book, 'clip');
          return true;
        }
        case 'translation': {
          if (!translation || !edit.translation) return false;
          const page = { ...book, page: change.page };
          const saved = await translation.save(page, { languages: change.languages, input: edit.translation.input, markdown: change.markdown }, edit.translation.snapshot);
          if (saved) translation.changed(page, edit.fileRevision);
          return saved;
        }
        case 'outline': {
          const stored = outlineDigest(await outline(book));
          if (stored === target && (!change.generated || stored !== expected)) return true;
          if (stored !== expected || !setOutline) return false;
          await setOutline(book.folder, book.filename, change.entries, undefined, change.generated);
          return true;
        }
        case 'index-reset':
        case 'index-import':
        case 'index': {
          if (!bookIndex) return false;
          const stored = await bookIndex.read(book);
          if (indexDigest(stored?.index ?? EMPTY_BOOK_INDEX) === target && (stored || change.kind === 'index-reset' && expected === null)) return true;
          if ((stored?.revision ?? null) !== expected) return false;
          const index = change.kind === 'index-reset' ? EMPTY_BOOK_INDEX : changedIndex(change, stored);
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
