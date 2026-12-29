import { scheduleVisiblePoll } from '../../model/visiblePoll.js';
import { STUDY_COMIC_OUTLINE_PATH, type ComicBook, type ComicOutlineStatus } from '../../../common/protocol/study-comic/index.js';
import { Emitter } from '../../model/page-translation/Emitter.js';

const REFRESH_MS = 4000;
const bookQuery = ({ folder, filename }: Omit<ComicBook, 'key'>) => new URLSearchParams({ folder, filename }).toString();
const sameSections = (sections: Set<string>, incoming: string[]) =>
  sections.size === incoming.length && incoming.every(key => sections.has(key));

type CreationBlocker = 'comicai' | 'noPreparedEpisodes' | 'loading' | 'failed';

export class StudyComicOutlineStatus extends Emitter {
  #snapshot: { published: Set<string>; existing: Set<string>; blockers: CreationBlocker[] } | null = null;
  #failed = false;
  #bookKey: string | null = null;
  #revision = 0;

  state(book: string, section: string): 'published' | 'unpublished' | 'unknown' {
    if (this.#bookKey !== book || !this.#snapshot) return 'unknown';
    return this.#snapshot.published.has(section) ? 'published' : 'unpublished';
  }

  creationBlockers(book: string, section: string): readonly CreationBlocker[] {
    if (this.#bookKey !== book || !this.#snapshot) {
      return [this.#bookKey === book && this.#failed ? 'failed' : 'loading'];
    }
    return this.#snapshot.existing.has(section) ? [] : this.#snapshot.blockers;
  }

  removed(book: ComicBook) {
    this.#update(book, 'none');
  }

  update(book: ComicBook, published: boolean) {
    this.#update(book, published ? 'published' : 'draft');
  }

  #update(book: ComicBook, state: 'none' | 'draft' | 'published') {
    if (this.#bookKey !== bookQuery(book)) return;
    this.#revision += 1;
    const snapshot = this.#snapshot;
    if (!snapshot) return;
    const published = state === 'published';
    const existing = state !== 'none';
    if (snapshot.published.has(book.key) === published && snapshot.existing.has(book.key) === existing) return;
    if (published) snapshot.published.add(book.key);
    else snapshot.published.delete(book.key);
    if (existing) snapshot.existing.add(book.key);
    else snapshot.existing.delete(book.key);
    this.emit();
  }

  watch(book: Omit<ComicBook, 'key'>) {
    const query = bookQuery(book);
    const controller = new AbortController();
    let cancelPoll: (() => void) | undefined;
    if (this.#bookKey !== query) {
      this.#bookKey = query;
      this.#snapshot = null;
      this.#failed = false;
      this.emit();
    }

    const refresh = async () => {
      const revision = this.#revision;
      const current = () => !controller.signal.aborted && this.#bookKey === query && this.#revision === revision;
      try {
        const response = await fetch(`${STUDY_COMIC_OUTLINE_PATH}?${query}`, { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Comic outline status request failed');
        const { published, existing, comicAiConfigured, hasPreparedEpisodes } = await response.json() as ComicOutlineStatus;
        if (!current()) return;
        const blockers: CreationBlocker[] = [];
        if (!comicAiConfigured) blockers.push('comicai');
        if (!hasPreparedEpisodes) blockers.push('noPreparedEpisodes');
        const before = this.#snapshot;
        if (before && sameSections(before.published, published) && sameSections(before.existing, existing) &&
          blockers.length === before.blockers.length && blockers.every((blocker, index) => blocker === before.blockers[index])) return;
        this.#snapshot = { published: new Set(published), existing: new Set(existing), blockers };
        this.#failed = false;
        this.emit();
      } catch {
        if (current() && !this.#snapshot && !this.#failed) {
          this.#failed = true;
          this.emit();
        }
      } finally {
        if (!controller.signal.aborted) cancelPoll = scheduleVisiblePoll(() => void refresh(), REFRESH_MS);
      }
    };

    void refresh();
    return () => {
      controller.abort();
      cancelPoll?.();
    };
  }
}
