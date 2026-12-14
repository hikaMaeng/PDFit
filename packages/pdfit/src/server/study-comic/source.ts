import { createHash } from 'node:crypto';
import { isBookPreface } from '../../common/outlines/preface.js';
import { isUntrustedTextLayer } from '../../common/ocr/textLayerQuality.js';
import { comicSection, type ComicBook, type ComicError, type ComicJob, type ComicSection } from '../../common/protocol/study-comic/index.js';
import type { BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';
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

export function createComicSource(ocr: OcrService, edits: PageEditCoordinator, readOutline: ReadOutline) {
  async function readSection(book: ComicBook) {
    const [entries, pageCount] = await Promise.all([readOutline(book.folder, book.filename), ocr.pdfPageCount(book.folder, book.filename)]);
    const section = entries && comicSection(entries, entries.findIndex((entry) => entry.key === book.key), pageCount);
    if (!section) throw new ComicFailure('outline');
    return section;
  }

  async function readPage(book: ComicBook, page: number): Promise<ComicSourcePage | 'blank' | null> {
    const cached = await ocr.getCachedPage(book.folder, book.filename, page - 1);
    if (cached?.source === 'blank') return 'blank';
    const text = cached?.text.trim();
    if (cached && text && (cached.edited || cached.source !== 'ocr-search-index' || !isUntrustedTextLayer('hidden', text))) {
      return { page, text, revision: cached.revision };
    }
    const pdf = await ocr.readPdfPageText(book.folder, book.filename, page - 1);
    if (pdf.emptyPage) return 'blank';
    const extracted = pdf.text.trim();
    return pdf.textLayer !== 'none' && !pdf.untrusted && extracted ? { page, text: extracted } : null;
  }

  async function continuation(book: ComicBook, section: ComicSection) {
    if (!section.nextTitle || section.sharedEnd) return {};
    const page = section.last + 1;
    const next = await readPage(book, page);
    if (!next) return { missingPage: page };
    const text = next === 'blank' ? '' : textBeforeHeading(next.text, section.nextTitle);
    return text ? { tail: { page, text } } : {};
  }

  const includeTail = (section: ComicSection, tail?: ComicSourcePage): ComicSection =>
    tail ? { ...section, last: tail.page, sharedEnd: true } : section;

  async function readSource(book: ComicBook, outlineSection: ComicSection) {
    const pages: ComicSourcePage[] = [];
    const missingPages: number[] = [];
    for (let page = outlineSection.first; page <= outlineSection.last; page += 1) {
      const result = await readPage(book, page);
      if (result === 'blank') continue;
      if (result) pages.push(result);
      else missingPages.push(page);
    }
    const { tail, missingPage } = await continuation(book, outlineSection);
    if (missingPage) missingPages.push(missingPage);
    if (tail) pages.push(tail);
    if (missingPages.length) throw new ComicSourceOcrFailure(missingPages);
    if (!pages.length) throw new ComicFailure('ocr');
    const section = includeTail(outlineSection, tail);
    const hash = createHash('sha256').update(JSON.stringify([section, pages])).digest('hex');
    return { pages, hash, section };
  }

  return {
    async section(book: ComicBook) {
      const section = await readSection(book);
      const { tail } = await continuation(book, section);
      return includeTail(section, tail);
    },
    async context(book: ComicBook, pages: ComicSourcePage[]): Promise<ComicSourceContext> {
      const entries = await readOutline(book.folder, book.filename);
      if (!entries) throw new ComicFailure('outline');
      const outline = entries.map(({ title, page, depth }) => ({ title, page, depth }));
      const preface: ComicSourceContext['preface'] = [];
      let budget = 12_000;
      const covered = new Set<number>();
      for (const [index, entry] of entries.entries()) {
        const first = entry.page;
        if (!isBookPreface(entry.title) || first === null || first < 1) continue;
        const next = entries.slice(index + 1).find(({ page, depth }) => page !== null && page > first && depth <= entry.depth);
        const last = Math.min(next?.page ? next.page - 1 : first, first + 5);
        const excerpt: ComicSourcePage[] = [];
        for (let page = first; page <= last && budget > 0; page++) {
          if (covered.has(page)) continue;
          const cached = await ocr.getCachedPage(book.folder, book.filename, page - 1);
          const text = cached?.text.trim().slice(0, budget);
          if (!text || cached?.source === 'blank' || (!cached?.edited && cached?.source === 'ocr-search-index' && isUntrustedTextLayer('hidden', text))) continue;
          budget -= text.length;
          covered.add(page);
          excerpt.push({ page, text });
        }
        if (excerpt.length) preface.push({ title: entry.title, pages: excerpt });
        if (budget <= 0) break;
      }
      return { pages, outline, preface };
    },
    async snapshot(book: ComicBook, pdfRevision?: string) {
      const version = pdfRevision ?? await edits.version(book);
      return edits.write(book, version, async () => {
        const { pages, hash, section } = await readSource(book, await readSection(book));
        return { pages, hash: `${version}:${hash}`, section, version };
      });
    },
    async commit<T>(book: ComicBook, snapshot: { version: string; hash: string }, save: (pages: ComicSourcePage[]) => Promise<T>) {
      return edits.write(book, snapshot.version, async () => {
        const section = await readSection(book);
        const { hash, pages } = await readSource(book, section);
        if (`${snapshot.version}:${hash}` !== snapshot.hash) throw new ComicFailure('changed');
        return save(pages);
      });
    },
  };
}
