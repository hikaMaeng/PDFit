import {
  BOOK_INDEX_MAX_ENTRIES, BOOK_INDEX_MAX_TERM_LENGTH, EMPTY_BOOK_INDEX, bookIndexTermKey, isBookIndexPage, parseBookIndex,
  type BookIndex, type BookIndexEntry, type IndexBook, type StoredBookIndex,
} from '../../../common/protocol/book-index/index.js';
import { loadBookIndex, saveBookIndex } from '../../api/bookIndex.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { subscribeBookContentChanges } from '../bookContentEvents.js';
import { INDEX_OCR_TEXT_LIMIT, mergeIndexEntries, parseIndexPages, parseOcrIndex } from './parseOcrIndex.js';

type EntryDraft = { previous?: BookIndexEntry; term: string; pages: string };
type IndexError = 'load' | 'save' | 'conflict' | 'unsupported' | 'entry' | 'limit' | 'import' | 'offset';

export class BookIndexModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private reloadNeeded = false;
  private changeOrigin?: string;
  private unsubscribeChanges?: () => void;
  private stored: StoredBookIndex | null = null;
  mode: 'view' | 'edit' | 'import' | 'reset' = 'view';
  pending: 'load' | 'save' | null = null;
  error: IndexError | null = null;
  filter = '';
  firstPdfPage = '1';
  draft: BookIndexEntry[] = [];
  entry: EntryDraft | null = null;
  rawText = '';
  review: string[] = [];

  constructor(private readonly book: IndexBook, private readonly pageRevision?: string | null) {}

  getVersion = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (!this.unsubscribeChanges) {
      // A retained draft may have missed writes while the popup was closed.
      if (this.mode !== 'view') this.reloadNeeded = true;
      this.changeOrigin ??= createBrowserUuid();
      this.unsubscribeChanges = subscribeBookContentChanges(this.book, (kind) => {
        if (kind !== 'index') return;
        this.reloadNeeded = true;
        this.refreshIfNeeded();
      }, this.changeOrigin);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size) return;
      this.unsubscribeChanges?.();
      this.unsubscribeChanges = undefined;
    };
  };

  private emit() {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  get hasSnapshot() { return this.stored !== null; }
  get savedIndex(): BookIndex { return this.stored?.index ?? EMPTY_BOOK_INDEX; }

  get canReset() {
    const { entries, firstPdfPage, pageMap } = this.savedIndex;
    return entries.length > 0 || firstPdfPage !== EMPTY_BOOK_INDEX.firstPdfPage || pageMap !== undefined;
  }

  confirmReset = () => {
    if (this.mode !== 'view' || this.pending || !this.canReset) return;
    this.error = null;
    this.mode = 'reset';
    this.emit();
  };

  reset = async () => {
    if (this.mode !== 'reset' || this.pending || this.error === 'conflict') return;
    if (this.reloadNeeded) {
      this.error = 'conflict';
      this.emit();
      return;
    }
    await this.write(EMPTY_BOOK_INDEX);
  };

  getDraftFirstPdfPage(pageCount: number): number | null {
    const input = this.firstPdfPage.normalize('NFKC').trim();
    const page = /^\d+$/u.test(input) ? Number(input) : NaN;
    return isBookIndexPage(page) && page <= pageCount ? page : null;
  }

  private refreshIfNeeded() {
    if (this.reloadNeeded && this.listeners.size && !this.pending && this.mode === 'view') void this.load();
  }

  load = async () => {
    if (this.pending || this.mode !== 'view') return;
    this.reloadNeeded = false;
    this.pending = 'load';
    this.error = null;
    this.emit();
    try {
      const result = await loadBookIndex(this.book);
      if (this.reloadNeeded) return;
      if (result.status === 'unsupported') this.error = 'unsupported';
      else if (this.stored?.revision !== result.stored?.revision) this.stored = result.stored;
    } catch {
      if (!this.reloadNeeded) this.error = 'load';
    } finally {
      this.pending = null;
      this.refreshIfNeeded();
      if (!this.pending) this.emit();
    }
  };

  edit = () => {
    this.draft = [...this.savedIndex.entries];
    this.firstPdfPage = String(this.savedIndex.firstPdfPage);
    this.filter = '';
    this.error = null;
    this.mode = 'edit';
    this.emit();
  };

  importText = () => {
    this.error = null;
    this.mode = 'import';
    this.emit();
  };

  backToEdit = () => {
    this.mode = 'edit';
    this.error = null;
    this.emit();
  };

  setRawText = (value: string) => {
    this.rawText = value;
    this.error = null;
    this.emit();
  };

  organize = () => {
    if (!this.rawText.trim() || this.rawText.length > INDEX_OCR_TEXT_LIMIT) return;
    const parsed = parseOcrIndex(this.rawText);
    const merged = mergeIndexEntries(this.draft, parsed.entries);
    this.review = [...parsed.review, ...merged.review];
    if (!parsed.entries.length) {
      this.error = 'import';
      this.emit();
      return;
    }
    this.draft = merged.entries;
    this.filter = '';
    this.backToEdit();
  };

  setFilter = (value: string) => {
    this.filter = value;
    this.emit();
  };

  setFirstPdfPage = (value: string) => {
    this.firstPdfPage = value;
    if (this.error === 'offset') this.error = null;
    this.emit();
  };

  openEntry = (previous?: BookIndexEntry) => {
    this.entry = { previous, term: previous?.term ?? '', pages: previous?.pages.join(', ') ?? '' };
    if (this.error !== 'conflict') this.error = null;
    this.emit();
  };

  setEntry = (field: 'term' | 'pages', value: string) => {
    if (!this.entry) return;
    this.entry[field] = value;
    if (this.error === 'entry') this.error = null;
    this.emit();
  };

  closeEntry = () => {
    this.entry = null;
    if (this.error === 'entry' || this.error === 'limit') this.error = null;
    this.emit();
  };

  removeEntry = () => {
    const previous = this.entry?.previous;
    if (previous) this.draft = this.draft.filter((entry) => entry !== previous);
    this.closeEntry();
  };

  applyEntry = () => {
    if (!this.entry) return;
    const { previous, term, pages } = this.entry;
    const parsed = parseIndexPages(pages);
    const key = bookIndexTermKey(term);
    if (!parsed || !key || term.length > BOOK_INDEX_MAX_TERM_LENGTH || /[\u0000-\u001f]/u.test(term) ||
      this.draft.some((entry) => entry !== previous && bookIndexTermKey(entry.term) === key)) {
      this.error = 'entry';
    } else if (!previous && this.draft.length >= BOOK_INDEX_MAX_ENTRIES) {
      this.error = 'limit';
    } else {
      const next = { term: term.trim(), pages: parsed };
      this.draft = previous ? this.draft.map((entry) => entry === previous ? next : entry) : [...this.draft, next];
      this.entry = null;
      this.filter = '';
      if (this.error !== 'conflict') this.error = null;
    }
    this.emit();
  };

  cancel = () => {
    this.reloadNeeded ||= this.error === 'conflict';
    this.clearDraft();
    this.refreshIfNeeded();
    if (!this.pending) this.emit();
  };

  private clearDraft() {
    this.mode = 'view';
    this.draft = [];
    this.entry = null;
    this.rawText = '';
    this.review = [];
    this.error = null;
    this.filter = '';
  }

  save = async (pageCount: number) => {
    if (this.mode !== 'edit' || this.pending || this.entry || this.error === 'conflict') return;
    const firstPdfPage = this.getDraftFirstPdfPage(pageCount);
    if (firstPdfPage === null) {
      this.error = 'offset';
      this.emit();
      return;
    }
    const pageMap = firstPdfPage === this.savedIndex.firstPdfPage ? this.savedIndex.pageMap : undefined;
    const index = parseBookIndex({ firstPdfPage, entries: this.draft, pageMap });
    if (!index) { this.error = 'entry'; this.emit(); return; }
    await this.write(index);
  };

  private async write(index: BookIndex) {
    this.pending = 'save';
    this.error = null;
    this.emit();
    try {
      const result = await saveBookIndex(this.book, { index, expectedRevision: this.stored?.revision ?? null }, this.pageRevision, this.changeOrigin);
      if (result.status === 'conflict') {
        const current = await loadBookIndex(this.book).catch(() => null);
        if (current?.status === 'loaded' && current.stored &&
          JSON.stringify(current.stored.index) === JSON.stringify(index)) {
          this.stored = current.stored;
          this.clearDraft();
        } else this.error = 'conflict';
      } else {
        this.stored = result.stored;
        this.clearDraft();
      }
    } catch {
      this.error = 'save';
    } finally {
      this.pending = null;
      this.refreshIfNeeded();
      if (!this.pending) this.emit();
    }
  }
}

const models = new Map<string, BookIndexModel>();
export function getBookIndexModel(book: IndexBook, pageRevision?: string | null): BookIndexModel {
  const bookKey = JSON.stringify([book.folder, book.filename, book.driveFileId, pageRevision]);
  const current = models.get(bookKey);
  const model = current ?? new BookIndexModel(book, pageRevision);
  models.delete(bookKey);
  models.set(bookKey, model);
  if (models.size > 20) {
    for (const [key, cached] of models) {
      if (cached === model || cached.pending || cached.mode !== 'view') continue;
      models.delete(key);
      break;
    }
  }
  return model;
}
