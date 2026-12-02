import { DEFAULT_TRANSLATION_LANGUAGES, type TranslationBook, type TranslationChange, type TranslationLanguageChange,
  type TranslationLanguages } from '../../../common/protocol/page-translation/index.js';
import { mapEditedPage, type PdfPageEditChange } from '../../../common/protocol/pdf-page-edit/index.js';
import { setTranslationLanguage } from '../../api/pageTranslation.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { Emitter } from './Emitter.js';
import { TranslationPageModel } from './page.js';

class BookLanguages extends Emitter {
  value = DEFAULT_TRANSLATION_LANGUAGES;
  ready = false;
  failed = false;
  private lastSaved = DEFAULT_TRANSLATION_LANGUAGES;
  private readVersion = 0;
  private writeVersion = 0;
  private confirmedVersion = 0;
  private tail = Promise.resolve();
  private refreshAfterWrite?: () => void;

  constructor(private readonly book: TranslationBook, private readonly origin: string) { super(); }

  read = () => {
    const readVersion = ++this.readVersion;
    const writeVersion = this.writeVersion;
    const pending = writeVersion !== this.confirmedVersion;
    return (languages: TranslationLanguages) => {
      if (pending || writeVersion !== this.writeVersion || readVersion !== this.readVersion) return;
      this.lastSaved = languages;
      if (this.ready && !this.failed && this.value.source === languages.source && this.value.target === languages.target) return;
      this.value = languages;
      this.ready = true;
      this.failed = false;
      this.emit();
    };
  };

  invalidate(refresh: () => void) {
    this.readVersion += 1;
    if (this.writeVersion === this.confirmedVersion) refresh();
    else this.refreshAfterWrite = refresh;
  }

  change = (change: TranslationLanguageChange) => {
    if (this.value[change.field] === change.language) return;
    const version = ++this.writeVersion;
    this.value = { ...this.value, [change.field]: change.language };
    this.failed = false;
    this.emit();
    this.tail = this.tail.then(async () => {
      let failed = false;
      try { this.lastSaved = await setTranslationLanguage(this.book, change, this.origin); }
      catch { failed = true; }
      this.confirmedVersion = version;
      if (version !== this.writeVersion) return;
      this.value = this.lastSaved;
      this.failed = failed;
      this.emit();
      const refresh = this.refreshAfterWrite;
      this.refreshAfterWrite = undefined;
      refresh?.();
    });
  };
}

class TranslationSession {
  readonly origin = createBrowserUuid();
  readonly languages: BookLanguages;
  private readonly pages = new Map<number, TranslationPageModel>();
  private readonly lifetime = new AbortController();

  constructor(readonly book: TranslationBook, public pageCount: number, readonly revision?: string | null) {
    this.languages = new BookLanguages(book, this.origin);
  }

  matches(book: TranslationBook) {
    return this.book.folder === book.folder && this.book.filename === book.filename;
  }

  page(number: number) {
    let page = this.pages.get(number);
    if (!page) {
      page = new TranslationPageModel({ ...this.book, page: number }, this.revision, this.origin, this.lifetime.signal, this.languages.read);
      this.pages.set(number, page);
      void page.load();
      void page.checkOcr();
    } else {
      page.invalidate(true);
      page.invalidateOcr();
    }
    return page;
  }

  invalidateResult(number: number, active: TranslationPageModel | undefined) {
    const page = this.pages.get(number);
    page?.invalidate(page === active);
  }

  dispose() { this.lifetime.abort(); }
}

class PageTranslationModel extends Emitter {
  target: { session: TranslationSession; page: TranslationPageModel } | null = null;
  private session?: TranslationSession;

  open(book: TranslationBook, page: number, pageCount: number, revision?: string | null) {
    const current = this.session;
    if (!current?.matches(book) || current.revision !== revision) {
      current?.dispose();
      this.session = new TranslationSession(book, pageCount, revision);
    }
    const session = this.session!;
    session.pageCount = pageCount;
    this.target = { session, page: session.page(page) };
    this.emit();
  }

  move(offset: number) {
    const target = this.target;
    if (target) this.selectPage(target.page.target.page + offset);
  }

  followViewerPage(book: TranslationBook, number: number) {
    if (this.target?.session.matches(book)) this.selectPage(number);
  }

  private selectPage(number: number) {
    const target = this.target;
    if (!target || number === target.page.target.page || number < 1 || number > target.session.pageCount) return;
    this.target = { session: target.session, page: target.session.page(number) };
    this.emit();
  }

  refresh = (book: TranslationBook, page?: number) => {
    if (!this.target?.session.matches(book)) return;
    const current = this.target.page;
    if (page !== undefined && current.target.page !== page) return;
    current.invalidate(true);
    current.invalidateOcr();
  };

  handleChange = (change: TranslationChange) => {
    const session = this.session;
    if (!session?.matches(change) || change.origin === session.origin) return;
    if (change.kind === 'languages') {
      session.languages.invalidate(() => {
        if (this.target?.session === session) this.target.page.invalidate(true, false);
      });
    } else if (!change.revision || !session.revision || change.revision === session.revision) {
      session.invalidateResult(change.page, this.target?.page);
    }
  };

  refreshOcr = (book: TranslationBook, pageIndex: number) => {
    if (this.target?.session.matches(book) && this.target.page.target.page === pageIndex + 1) this.target.page.invalidateOcr();
  };

  updateDocument = (book: TranslationBook, revision?: string | null, change?: PdfPageEditChange, pageCount?: number) => {
    const session = this.session;
    if (!session?.matches(book)) return;
    if (session.revision === revision) {
      if (pageCount && pageCount !== session.pageCount) {
        session.pageCount = pageCount;
        this.target = this.target && { ...this.target };
        this.emit();
      }
      return;
    }
    const current = this.target?.page.target.page;
    const count = change?.pageCount ?? pageCount ?? session.pageCount;
    if (!current) { this.dispose(book.folder, book.filename); return; }
    const mapped = change ? mapEditedPage(current, change) ?? current : current;
    this.open(book, Math.min(mapped, count), count, revision);
  };

  close = () => {
    this.target = null;
    this.emit();
  };

  dispose = (folder: string, filename: string) => {
    if (!this.session?.matches({ folder, filename })) return;
    this.session.dispose();
    this.session = undefined;
    this.close();
  };
}

export const pageTranslationModel = new PageTranslationModel();
