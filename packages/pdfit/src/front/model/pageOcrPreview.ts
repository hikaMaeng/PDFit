import type { PageOcrResult } from '../../common/protocol/ocr/index.js';
import { getCachedPageText } from '../api/ocr.js';

type Book = { folder: string; filename: string };
type Page = Book & { page: number; revision?: string | null };
const sameBook = (a: Book, b: Book) => a.folder === b.folder && a.filename === b.filename;
const samePage = (a: Page, b: Page) => sameBook(a, b) && a.page === b.page && a.revision === b.revision;

// Only the active viewer and its last few pages. Never cache misses or start recognition.
export class PageOcrPreview {
  private pages: (Page & { result: PageOcrResult })[] = [];
  private pending?: Page & { controller: AbortController; timer: ReturnType<typeof setTimeout> };

  forget(book: Book, page?: number) {
    const matches = (item: Page) => sameBook(item, book) && (page === undefined || item.page === page);
    if (this.pending && matches(this.pending)) {
      clearTimeout(this.pending.timer);
      this.pending.controller.abort();
      this.pending = undefined;
    }
    this.pages = this.pages.filter(item => !matches(item));
  }

  read(page: Page) {
    return this.pages.find(item => samePage(item, page))?.result;
  }

  remember(page: Page, result: PageOcrResult | null) {
    this.forget(page, page.page);
    if (!page.revision || !result || result.pageIndex !== page.page - 1) return;
    this.pages.unshift({ ...page, result });
    this.pages.length = Math.min(3, this.pages.length);
  }

  schedule(page: Page) {
    if (this.pending) {
      if (samePage(this.pending, page)) return;
      this.forget(this.pending, this.pending.page);
    }
    if (!page.revision || page.page < 1 || this.read(page)) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await getCachedPageText(page.folder, page.filename, page.page - 1, controller.signal, page.revision);
        if (!controller.signal.aborted) this.remember(page, result);
      } catch { /* Opening the popup always makes its own authoritative request. */ }
      finally { if (this.pending?.controller === controller) this.pending = undefined; }
    }, 220);
    this.pending = { ...page, controller, timer };
  }
}
