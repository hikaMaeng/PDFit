import { STUDY_COMIC_OUTLINE_PATH, type ComicBook, type ComicOutlineStatus } from '../../../common/protocol/study-comic/index.js';
import { Emitter } from '../../model/page-translation/Emitter.js';

const REFRESH_MS = 4000;

export class StudyComicOutlineStatus extends Emitter {
  #published: Set<string> | null = null;
  #bookKey: string | null = null;

  state(book: string, section: string): 'published' | 'unpublished' | 'unknown' {
    if (this.#bookKey !== book || !this.#published) return 'unknown';
    return this.#published.has(section) ? 'published' : 'unpublished';
  }

  watch(book: Omit<ComicBook, 'key'>) {
    const query = new URLSearchParams(book).toString();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    if (this.#bookKey !== query) {
      this.#bookKey = query;
      this.#published = null;
      this.emit();
    }

    const refresh = async () => {
      try {
        const response = await fetch(`${STUDY_COMIC_OUTLINE_PATH}?${query}`, { signal: controller.signal });
        if (!response.ok) return;
        const { published } = await response.json() as ComicOutlineStatus;
        if (controller.signal.aborted || this.#bookKey !== query) return;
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
