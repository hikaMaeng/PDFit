import { createHash } from 'node:crypto';
import { isUntrustedTextLayer } from '../../common/ocr/textLayerQuality.js';
import { comicSection, MAX_COMIC_PAGES, type ComicBook, type ComicError, type ComicSection } from '../../common/protocol/study-comic/index.js';
import type { BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';

export class ComicFailure extends Error {
  constructor(readonly code: ComicError) { super(code); }
}

export type ReadOutline = (folder: string, filename: string) => Promise<BookOutlineEntry[] | null>;
const MAX_SOURCE_CHARS = 28_000;

export function createComicSource(ocr: OcrService, edits: PageEditCoordinator, readOutline: ReadOutline) {
  async function readSection(book: ComicBook) {
    const [entries, pageCount] = await Promise.all([readOutline(book.folder, book.filename), ocr.pdfPageCount(book.folder, book.filename)]);
    const section = entries && comicSection(entries, entries.findIndex((entry) => entry.key === book.key), pageCount);
    if (!section) throw new ComicFailure('outline');
    return section;
  }

  async function readSource(book: ComicBook, section: ComicSection) {
    if (section.last - section.first + 1 > MAX_COMIC_PAGES) throw new ComicFailure('length');
    const pages: Array<{ page: number; text: string; revision?: string }> = [];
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
    async snapshot(book: ComicBook) {
      const version = await edits.version(book);
      return edits.write(book, version, async () => {
        const section = await readSection(book);
        const { pages, hash } = await readSource(book, section);
        return { pages, hash: `${version}:${hash}`, section, version };
      });
    },
    async commit<T>(book: ComicBook, snapshot: { version: string; hash: string }, save: () => Promise<T>) {
      return edits.write(book, snapshot.version, async () => {
        const section = await readSection(book);
        if (`${snapshot.version}:${(await readSource(book, section)).hash}` !== snapshot.hash) throw new ComicFailure('changed');
        return save();
      });
    },
  };
}
