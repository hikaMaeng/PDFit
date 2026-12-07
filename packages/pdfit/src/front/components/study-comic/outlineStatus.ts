import { STUDY_COMIC_OUTLINE_PATH, type ComicBook, type ComicOutlineStatus } from '../../../common/protocol/study-comic/index.js';
import { Emitter } from '../../model/page-translation/Emitter.js';

const REFRESH_MS = 4000;
const bookQuery = ({ folder, filename }: Omit<ComicBook, 'key'>) => new URLSearchParams({ folder, filename }).toString();

export class StudyComicOutlineStatus extends Emitter {
  #published: Set<string> | null = null;
  #bookKey: string | null = null;
  #revision = 0;

  state(book: string, section: string): 'published' | 'unpublished' | 'unknown' {
    if (this.#bookKey !== book || !this.#published) return 'unknown';
    return this.#published.has(section) ? 'published' : 'unpublished';
  }

  removed(book: ComicBook) {
    this.update(book, false);
  }

  update(book: ComicBook, published: boolean) {
    if (this.#bookKey !== bookQuery(book)) return;
    this.#revision += 1;
    if (!this.#published || this.#published.has(book.key) === published) return;
    if (published) this.#published.add(book.key);
    else this.#published.delete(book.key);
    this.emit();
  }

  watch(book: Omit<ComicBook, 'key'>) {
    const query = bookQuery(book);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    if (this.#bookKey !== query) {
      this.#bookKey = query;
      this.#published = null;
      this.emit();
    }

    const refresh = async () => {
      const revision = this.#revision;
      try {
        const response = await fetch(`${STUDY_COMIC_OUTLINE_PATH}?${query}`, { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) return;
        const { published } = await response.json() as ComicOutlineStatus;
        if (controller.signal.aborted || this.#bookKey !== query || this.#revision !== revision) return;
        const next = new Set(published);
        if (this.#published?.size === next.size && published.every((key) => this.#published?.has(key))) return;
        this.#published = next;
        this.emit();
      } catch {
        // Continue refreshing while the outline is open.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), REFRESH_MS);
      }
    };

    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }
}
