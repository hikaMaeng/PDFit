import { PUBLISHED_COMMENTS_PATH, PUBLISHED_PAGE_SIZE, type PublicationOrder, type PublishedComment,
  type PublishedPage } from '../../common/protocol/book-comments/index.js';
import { Emitter } from './Emitter.js';
import { publishBookContentChange } from './bookContentEvents.js';

export function pageNumbers(page: number, count: number) {
  const start = Math.max(1, Math.min(page - 2, count - 4));
  return Array.from({ length: Math.min(count, 5) }, (_, i) => start + i);
}

export class PublishedComments extends Emitter {
  order: PublicationOrder = 'latest';
  result?: PublishedPage;
  error?: 'load' | 'remove';
  removing = false;
  private request?: AbortController;
  get loading() { return !!this.request; }
  get pages() { return Math.ceil((this.result?.total ?? 0) / PUBLISHED_PAGE_SIZE); }

  async load(page = this.result?.page ?? 1, order = this.order) {
    if (this.removing) return;
    this.request?.abort();
    const request = this.request = new AbortController();
    this.order = order;
    this.error = undefined;
    this.emit();
    try {
      const response = await fetch(PUBLISHED_COMMENTS_PATH + '?' + new URLSearchParams({ page: String(page), order }),
        { signal: request.signal, cache: 'no-store' });
      if (!response.ok) throw new Error();
      const data: PublishedPage = await response.json();
      if (!request.signal.aborted) this.result = data;
    } catch {
      if (!request.signal.aborted) this.error = 'load';
    } finally {
      if (!request.signal.aborted) {
        this.request = undefined;
        this.emit();
      }
    }
  }

  async remove(item: PublishedComment) {
    if (this.removing || this.loading) return;
    this.removing = true;
    this.error = undefined;
    this.emit();
    try {
      const response = await fetch(PUBLISHED_COMMENTS_PATH + '/' + item.postId, { method: 'DELETE' });
      if (!response.ok && response.status !== 404) throw new Error();
      if (item.book) publishBookContentChange(item.book, 'comments');
      else window.dispatchEvent(new Event('library-comments-changed'));
    } catch {
      this.error = 'remove';
    } finally {
      this.removing = false;
      if (this.error) this.emit();
      else await this.load();
    }
  }
}

export const publishedComments = new PublishedComments();
