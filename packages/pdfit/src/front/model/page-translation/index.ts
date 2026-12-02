import { DEFAULT_TRANSLATION_LANGUAGES, type TranslationBook, type TranslationLanguageChange,
  type TranslationLanguages } from '../../../common/protocol/page-translation/index.js';
import { setTranslationLanguage } from '../../api/pageTranslation.js';
import { Emitter } from './Emitter.js';
import { TranslationPageModel } from './page.js';

class BookLanguages extends Emitter {
  value = DEFAULT_TRANSLATION_LANGUAGES;
  ready = false;
  failed = false;
  private lastSaved = DEFAULT_TRANSLATION_LANGUAGES;
  private writeVersion = 0;
  private confirmedVersion = 0;
  private tail = Promise.resolve();

  constructor(private readonly book: TranslationBook) { super(); }

  read = () => {
    const version = this.writeVersion;
    const pending = version !== this.confirmedVersion;
    return (languages: TranslationLanguages) => {
      if (pending || version !== this.writeVersion) return;
      this.value = this.lastSaved = languages;
      this.ready = true;
      this.failed = false;
      this.emit();
    };
  };

  change = (change: TranslationLanguageChange) => {
    const version = ++this.writeVersion;
    this.value = { ...this.value, [change.field]: change.language };
    this.failed = false;
    this.emit();
    this.tail = this.tail.then(async () => {
      let failed = false;
      try { this.lastSaved = await setTranslationLanguage(this.book, change); }
      catch { failed = true; }
      this.confirmedVersion = version;
      if (version !== this.writeVersion) return;
      this.value = this.lastSaved;
      this.failed = failed;
      this.emit();
    });
  };
}

class TranslationSession {
  readonly languages: BookLanguages;
  private readonly pages = new Map<number, TranslationPageModel>();
  private readonly lifetime = new AbortController();

  constructor(readonly book: TranslationBook, readonly pageCount: number, readonly revision?: string | null) {
    this.languages = new BookLanguages(book);
  }

  page(number: number, reopen: boolean) {
    let page = this.pages.get(number);
    if (!page) {
      page = new TranslationPageModel({ ...this.book, page: number }, this.revision, this.lifetime.signal, this.languages.read);
      this.pages.set(number, page);
      void page.load();
    } else if (reopen || (!page.loaded && !page.loading)) void page.load();
    void page.checkOcr();
    return page;
  }

  dispose() { this.lifetime.abort(); }
}

class PageTranslationModel extends Emitter {
  target: { session: TranslationSession; page: TranslationPageModel } | null = null;
  private session?: TranslationSession;

  open(book: TranslationBook, page: number, pageCount: number, revision?: string | null) {
    const current = this.session;
    if (!current || current.book.folder !== book.folder || current.book.filename !== book.filename || current.revision !== revision) {
      current?.dispose();
      this.session = new TranslationSession(book, pageCount, revision);
    }
    const session = this.session!;
    this.target = { session, page: session.page(page, !this.target) };
    this.emit();
  }

  move(offset: number) {
    if (!this.target) return;
    const { session, page } = this.target;
    const number = page.target.page + offset;
    if (number < 1 || number > session.pageCount) return;
    this.target = { session, page: session.page(number, false) };
    this.emit();
  }

  close = () => {
    this.target = null;
    this.emit();
  };

  dispose = (folder: string, filename: string) => {
    if (this.session?.book.folder !== folder || this.session.book.filename !== filename) return;
    this.session.dispose();
    this.session = undefined;
    this.close();
  };
}

export const pageTranslationModel = new PageTranslationModel();
