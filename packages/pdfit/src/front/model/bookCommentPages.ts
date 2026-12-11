import { bookCommentPagesUrl, parseBookCommentReferencePages, type CommentBook } from '../../common/protocol/book-comments/index.js';
import { subscribeBookContentChanges } from './bookContentEvents.js';

const EMPTY_PAGES: ReadonlySet<number> = new Set();

export class BookCommentPages {
  private readonly listeners = new Set<() => void>();
  private pages = EMPTY_PAGES;
  private request?: AbortController;
  private unsubscribeChanges?: () => void;

  constructor(private readonly book: CommentBook) {}

  getSnapshot = () => this.pages;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.unsubscribeChanges = subscribeBookContentChanges(this.book, (kind) => {
        if (kind === 'comments') void this.load();
      });
      void this.load();
    }
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        this.unsubscribeChanges?.();
        this.request?.abort();
      }
    };
  };

  private async load() {
    this.request?.abort();
    const request = this.request = new AbortController();
    try {
      const response = await fetch(bookCommentPagesUrl(this.book), { signal: request.signal });
      const pages = response.ok ? parseBookCommentReferencePages(await response.json()) : null;
      if (!pages || request.signal.aborted || (pages.length === this.pages.size && pages.every((page) => this.pages.has(page)))) return;
      this.pages = new Set(pages);
      this.listeners.forEach((listener) => listener());
    } catch {
      // Preserve the last successfully loaded marks.
    }
  }
}

export const emptyBookCommentPages = { subscribe: () => () => {}, getSnapshot: () => EMPTY_PAGES };
