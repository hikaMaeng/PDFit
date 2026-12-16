import { createHash } from 'node:crypto';
import { isBookPreface } from '../../common/outlines/preface.js';
import { isUntrustedTextLayer } from '../../common/ocr/textLayerQuality.js';
import { comicSection, type ComicBook, type ComicError, type ComicJob, type ComicSection } from '../../common/protocol/study-comic/index.js';
import type { PageOcrResult } from '../../common/protocol/ocr/index.js';
import type { BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import { OcrScanError } from '../ocr/ocrScan.js';
import type { OcrService } from '../ocr/ocrService.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';
import { LibraryOfflineError } from '../services/libraryVolume.js';
import { textBeforeHeading } from './sectionHeadings.js';

export class ComicFailure extends Error {
  constructor(readonly code: ComicError, cause?: unknown) { super(code, { cause }); }
}

export class ComicSourceOcrFailure extends ComicFailure {
  constructor(readonly missingPages: number[]) { super('ocr'); }
}

export function comicErrorCode(error: unknown): ComicError {
  if (error instanceof ComicFailure) return error.code;
  if (error instanceof PdfPageEditError) return 'changed';
  console.warn('[study-comic] Operation failed:', error instanceof Error ? error.name : 'Error');
  return 'failed';
}

export const comicJobActive = (job?: ComicJob | null) => job?.phase === 'script' || job?.phase === 'images';

const COMIC_SOURCE_SNAPSHOT = /^[0-9a-f]{64}:([0-9a-f]{64})$/;
const OCR_PAGE_BATCH_SIZE = 32;

export function sameComicSource(left: string, right: string): boolean {
  if (left === right) return true;
  // The file revision can change after a library remount. Compare the verified section and OCR digest.
  const digest = COMIC_SOURCE_SNAPSHOT.exec(left)?.[1];
  return digest !== undefined && digest === COMIC_SOURCE_SNAPSHOT.exec(right)?.[1];
}

// A corrected OCR submission must still refer to the same PDF revision.
export function correctedComicSource(previous: string, current: string): boolean {
  return COMIC_SOURCE_SNAPSHOT.test(previous) && COMIC_SOURCE_SNAPSHOT.test(current) &&
    previous.split(':')[0] === current.split(':')[0] && !sameComicSource(previous, current);
}

export type ReadOutline = (folder: string, filename: string) => Promise<BookOutlineEntry[] | null>;
export type ComicSourcePage = { page: number; text: string; revision?: string };
export type ComicSourceContext = {
  pages: ComicSourcePage[];
  outline: Array<{ title: string; page: number | null; depth: number }>;
  preface: Array<{ title: string; pages: ComicSourcePage[] }>;
};

async function sourcePhase<T>(phase: 'section' | 'snapshot' | 'context' | 'commit', read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch (error) {
    if (error instanceof LibraryOfflineError) console.warn('[study-comic source]', { phase, volumeFailure: error.volumeFailure });
    else if (!(error instanceof ComicFailure) && !(error instanceof PdfPageEditError)) {
      const status = (error as { status?: unknown } | null)?.status;
      console.warn('[study-comic source]', { phase, status: typeof status === 'number' ? status : undefined });
    }
    if (error instanceof OcrScanError && error.reason === 'source-changed') throw new ComicFailure('changed', error);
    throw error;
  }
}

export function createComicSource(ocr: OcrService, edits: PageEditCoordinator, readOutline: ReadOutline) {
  const snapshotRevisions = new WeakMap<ComicSourcePage[], string>();

  function cachedReader(book: ComicBook, sourceRevision?: string) {
    const readMany = ocr.getCachedPages?.bind(ocr, book.folder, book.filename);
    const readBatch = readMany && (async (indices: number[]) => {
      const result = await readMany(indices, sourceRevision);
      sourceRevision = result.sourceRevision;
      return result.pages;
    });
    return {
      get revision() { return sourceRevision; },
      async verify() { await readBatch?.([]); },
      async *pages(first: number, last: number, covered?: ReadonlySet<number>) {
        for (let start = first; start <= last; start += OCR_PAGE_BATCH_SIZE) {
          const indices: number[] = [];
          for (let page = start; page < start + OCR_PAGE_BATCH_SIZE && page <= last; page++) {
            if (!covered?.has(page)) indices.push(page - 1);
          }
          const batch = readBatch && indices.length ? await readBatch(indices) : null;
          for (const [offset, index] of indices.entries()) {
            const cached = batch ? batch[offset] : await ocr.getCachedPage(book.folder, book.filename, index);
            yield { page: index + 1, cached };
          }
        }
      },
    };
  }

  async function readSection(book: ComicBook) {
    const [entries, pageCount] = await Promise.all([readOutline(book.folder, book.filename), ocr.pdfPageCount(book.folder, book.filename, true)]);
    const section = entries && comicSection(entries, entries.findIndex((entry) => entry.key === book.key), pageCount);
    if (!section) throw new ComicFailure('outline');
    return section;
  }

  function cachedSourcePage(page: number, cached: PageOcrResult | null): ComicSourcePage | 'blank' | null {
    if (cached?.source === 'blank') return 'blank';
    const text = cached?.text.trim();
    if (cached && text && (cached.edited || cached.source !== 'ocr-search-index' || !isUntrustedTextLayer('hidden', text))) {
      return { page, text, revision: cached.revision };
    }
    return null;
  }

  async function readPdfPage(book: ComicBook, page: number): Promise<ComicSourcePage | 'blank' | null> {
    const pdf = await ocr.readPdfPageText(book.folder, book.filename, page - 1);
    if (pdf.emptyPage) return 'blank';
    const extracted = pdf.text.trim();
    return pdf.textLayer !== 'none' && !pdf.untrusted && extracted ? { page, text: extracted } : null;
  }

  function continuation(page: number, nextTitle: string, next: ComicSourcePage | 'blank' | null) {
    if (!next) return { missingPage: page };
    const text = next === 'blank' ? '' : textBeforeHeading(next.text, nextTitle);
    return text ? { tail: { page, text } } : {};
  }

  const includeTail = (section: ComicSection, tail?: ComicSourcePage): ComicSection =>
    tail ? { ...section, last: tail.page, sharedEnd: true } : section;

  async function readSource(book: ComicBook) {
    const reader = cachedReader(book);
    await reader.verify();
    const outlineSection = await readSection(book);
    const nextTitle = outlineSection.sharedEnd ? undefined : outlineSection.nextTitle;
    const last = outlineSection.last + (nextTitle ? 1 : 0);
    const pages: ComicSourcePage[] = [];
    const missingPages: number[] = [];
    let tail: ComicSourcePage | undefined;
    let usedPdfText = false;
    for await (const { page, cached } of reader.pages(outlineSection.first, last)) {
      let result = cachedSourcePage(page, cached);
      if (!result) {
        usedPdfText = true;
        result = await readPdfPage(book, page);
      }
      if (nextTitle && page === last) {
        const next = continuation(page, nextTitle, result);
        tail = next.tail;
        if (next.missingPage) missingPages.push(next.missingPage);
        if (tail) pages.push(tail);
        continue;
      }
      if (result === 'blank') continue;
      if (result) pages.push(result);
      else missingPages.push(page);
    }
    if (usedPdfText) await reader.verify();
    if (missingPages.length) throw new ComicSourceOcrFailure(missingPages);
    if (!pages.length) throw new ComicFailure('ocr');
    const section = includeTail(outlineSection, tail);
    const hash = createHash('sha256').update(JSON.stringify([section, pages])).digest('hex');
    if (reader.revision !== undefined) snapshotRevisions.set(pages, reader.revision);
    return { pages, hash, section };
  }

  return {
    section: (book: ComicBook) => sourcePhase('section', async () => {
      const section = await readSection(book);
      if (!section.nextTitle || section.sharedEnd) return section;
      const page = section.last + 1;
      const cached = await ocr.getCachedPage(book.folder, book.filename, page - 1);
      const { tail } = continuation(page, section.nextTitle, cachedSourcePage(page, cached) ?? await readPdfPage(book, page));
      return includeTail(section, tail);
    }),
    context: (book: ComicBook, pages: ComicSourcePage[]) => sourcePhase('context', async (): Promise<ComicSourceContext> => {
      const entries = await readOutline(book.folder, book.filename);
      if (!entries) throw new ComicFailure('outline');
      const outline = entries.map(({ title, page, depth }) => ({ title, page, depth }));
      const preface: ComicSourceContext['preface'] = [];
      let budget = 12_000;
      const covered = new Set<number>();
      const reader = cachedReader(book, snapshotRevisions.get(pages));
      for (const [index, entry] of entries.entries()) {
        const first = entry.page;
        if (!isBookPreface(entry.title) || first === null || first < 1) continue;
        const next = entries.slice(index + 1).find(({ page, depth }) => page !== null && page > first && depth <= entry.depth);
        const last = Math.min(next?.page ? next.page - 1 : first, first + 5);
        const excerpt: ComicSourcePage[] = [];
        for await (const { page, cached } of reader.pages(first, last, covered)) {
          const text = cached?.text.trim().slice(0, budget);
          if (!text || cached?.source === 'blank' || (!cached?.edited && cached?.source === 'ocr-search-index' && isUntrustedTextLayer('hidden', text))) continue;
          budget -= text.length;
          covered.add(page);
          excerpt.push({ page, text });
          if (budget <= 0) break;
        }
        if (excerpt.length) preface.push({ title: entry.title, pages: excerpt });
        if (budget <= 0) break;
      }
      return { pages, outline, preface };
    }),
    snapshot: (book: ComicBook, pdfRevision?: string) => sourcePhase('snapshot', async () => {
      const version = pdfRevision ?? await edits.version(book);
      return edits.write(book, version, async () => {
        const { pages, hash, section } = await readSource(book);
        return { pages, hash: `${version}:${hash}`, section, version };
      });
    }),
    commit: <T>(book: ComicBook, snapshot: { version: string; hash: string }, save: (pages: ComicSourcePage[]) => Promise<T>) => sourcePhase('commit', () => {
      return edits.write(book, snapshot.version, async () => {
        const { hash, pages } = await readSource(book);
        if (`${snapshot.version}:${hash}` !== snapshot.hash) throw new ComicFailure('changed');
        return save(pages);
      });
    }),
  };
}
