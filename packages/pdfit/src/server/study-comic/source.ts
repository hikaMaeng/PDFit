import { createHash } from 'node:crypto';
import { isUntrustedTextLayer } from '../../common/ocr/textLayerQuality.js';
import { comicSection, MAX_COMIC_PAGES, type ComicBook, type ComicError, type ComicSection } from '../../common/protocol/study-comic/index.js';
import type { BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';

export class ComicFailure extends Error {
  constructor(readonly code: ComicError, cause?: unknown) { super(code, { cause }); }
}

export type ReadOutline = (folder: string, filename: string) => Promise<BookOutlineEntry[] | null>;
export type ComicSourcePage = { page: number; text: string; revision?: string };
export type ComicSourceContext = {
  pages: ComicSourcePage[];
  outline: Array<{ title: string; page: number | null; depth: number }>;
  preface: Array<{ title: string; pages: ComicSourcePage[] }>;
};
const MAX_SOURCE_CHARS = 28_000;
const PREFACE_TITLE = /^(?:옮긴이\s*머릿?말|머릿?말|들어가며|들어가는\s*말|서문|서언|저자\s*서문|책을\s*펴내며|한국의\s*독자들에게|preface|foreword|introduction|prologue|はじめに|まえがき)(?:$|\s|[.:：])/iu;

export function createComicSource(ocr: OcrService, edits: PageEditCoordinator, readOutline: ReadOutline) {
  async function readSection(book: ComicBook) {
    const [entries, pageCount] = await Promise.all([readOutline(book.folder, book.filename), ocr.pdfPageCount(book.folder, book.filename)]);
    const section = entries && comicSection(entries, entries.findIndex((entry) => entry.key === book.key), pageCount);
    if (!section) throw new ComicFailure('outline');
    return section;
  }

  async function readSource(book: ComicBook, section: ComicSection) {
    if (section.last - section.first + 1 > MAX_COMIC_PAGES) throw new ComicFailure('length');
    const pages: ComicSourcePage[] = [];
    let length = 0;
    for (let page = section.first; page <= section.last; page += 1) {
      const cached = await ocr.getCachedPage(book.folder, book.filename, page - 1);
      const text = cached?.text.trim();
      // A scan/import must already have saved readable OCR for each page in the section.
      if (!cached || !text || (!cached.edited && cached.source === 'ocr-search-index' && isUntrustedTextLayer('hidden', text))) throw new ComicFailure('ocr');
      length += text.length;
      if (length > MAX_SOURCE_CHARS) throw new ComicFailure('length');
      pages.push({ page, text, revision: cached.revision });
    }
    const hash = createHash('sha256').update(JSON.stringify([section, pages])).digest('hex');
    return { pages, hash };
  }

  return {
    async section(book: ComicBook) { return readSection(book); },
    async context(book: ComicBook, pages: ComicSourcePage[]): Promise<ComicSourceContext> {
      const entries = await readOutline(book.folder, book.filename);
      if (!entries) throw new ComicFailure('outline');
      const outline = entries.map(({ title, page, depth }) => ({ title, page, depth }));
      const preface: ComicSourceContext['preface'] = [];
      let budget = 12_000;
      for (const [index, entry] of entries.entries()) {
        const first = entry.page;
        if (!PREFACE_TITLE.test(entry.title.trim()) || first === null || first < 1) continue;
        const next = entries.slice(index + 1).find(({ page, depth }) => page !== null && page > first && depth <= entry.depth);
        const last = Math.min(next?.page ? next.page - 1 : first, first + 5);
        const excerpt: ComicSourcePage[] = [];
        for (let page = first; page <= last && budget > 0; page++) {
          const cached = await ocr.getCachedPage(book.folder, book.filename, page - 1);
          const text = cached?.text.trim().slice(0, budget);
          if (!text || (!cached?.edited && cached?.source === 'ocr-search-index' && isUntrustedTextLayer('hidden', text))) continue;
          budget -= text.length;
          excerpt.push({ page, text });
        }
        preface.push({ title: entry.title, pages: excerpt });
        if (budget <= 0) break;
      }
      return { pages, outline, preface };
    },
    async snapshot(book: ComicBook) {
      const version = await edits.version(book);
      return edits.write(book, version, async () => {
        const section = await readSection(book);
        const { pages, hash } = await readSource(book, section);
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
