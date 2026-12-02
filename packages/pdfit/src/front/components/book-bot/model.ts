import {
  BOOK_BOT_PATH, BOOK_BOT_SESSIONS, parseBookBotSession, parseBookBotSessions,
  type BookBotBook, type BookBotContext, type BookBotSession, type BookBotSessionSummary, type BookBotTurn,
} from '../../../common/protocol/book-bot/index.js';
import type { BookOutlineEntry } from '../../../common/protocol/outlines/index.js';
import { outlinesApi } from '../../api/outlines.js';
import { pageRevisionFromUrl } from '../../api/pageRevision.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { getBookIndexModel } from '../../model/book-index/model.js';
import { pageOcrModel } from '../../model/pageOcr.js';
import { viewerPopupBookKey } from '../../model/viewerPopupGeometry.js';
import { publishWindowSyncMessage } from '../../model/windowSync.js';
import { readPdfOutlineFromUrl } from '../../viewer/readPdfOutlineFromUrl.js';
import { publishBookCommentChange } from '../book-comments/countModel.js';
import { viewerBookCommentsModel } from '../book-comments/model.js';
import { BookBotSessionModel } from './sessionModel.js';

export class BookBotModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private readonly bookQuery: URLSearchParams;
  private readonly draft: BookBotSessionModel;
  private readonly chats = new Map<string, BookBotSessionModel>();
  private sessions: BookBotSessionSummary[] = [];
  private retryLoad: (() => Promise<void>) | null = null;
  private outline: Promise<BookOutlineEntry[] | undefined> | null = null;
  private context: BookBotContext | undefined;
  private documentUrl = '';
  readonly popupBookKey: string;

  open = false;
  history = false;
  loading = false;
  loadError = false;
  active: BookBotSessionModel | null = null;

  constructor(private readonly book: BookBotBook) {
    this.popupBookKey = viewerPopupBookKey(book);
    this.bookQuery = new URLSearchParams({ folder: book.folder, filename: book.filename });
    if (book.driveFileId) this.bookQuery.set('driveFileId', book.driveFileId);
    this.draft = new BookBotSessionModel(this, createBrowserUuid());
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getVersion = () => this.version;

  private emit() {
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }

  sessionChanged() { this.emit(); }

  url(path: string, id?: string) {
    const query = new URLSearchParams(this.bookQuery);
    if (id) query.set('id', id);
    return `${BOOK_BOT_PATH}${path}?${query}`;
  }

  toggle(documentUrl: string) {
    if (this.open) { this.close(); return; }
    this.open = true;
    this.refreshDocument(documentUrl);
    if (!this.active && !this.loading) void this.loadSession('latest');
    else this.emit();
  }

  close() {
    this.open = false;
    this.emit();
  }

  refreshDocument(url: string) {
    if (url === this.documentUrl) return;
    this.documentUrl = url;
    this.context = undefined;
    this.outline = null;
  }

  openSession(documentUrl: string, id: string): boolean {
    if (this.loading) return false;
    this.open = true;
    this.refreshDocument(documentUrl);
    void this.loadSession(id);
    return true;
  }

  showChat() {
    this.history = false;
    this.loadError = false;
    this.retryLoad = null;
    this.emit();
  }

  get historySessions(): BookBotSessionSummary[] {
    const rows = new Map(this.sessions.map((session) => [session.id, session]));
    for (const model of [this.draft, ...this.chats.values()]) {
      const summary = model.summary;
      if (summary && !rows.get(summary.id)?.title) rows.set(summary.id, summary);
    }
    return [...rows.values()].sort((left, right) =>
      right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id));
  }

  loadHistory = () => this.load(async () => {
    this.history = true;
    const response = await fetch(this.url(BOOK_BOT_SESSIONS));
    const result = response.ok ? parseBookBotSessions(await response.json()) : null;
    if (!result) throw new Error('Failed to load Bot sessions');
    this.sessions = result.sessions;
  });

  private localSession(id: string) {
    return this.draft.summary?.id === id ? this.draft : this.chats.get(id);
  }

  private remember(session: BookBotSession): BookBotSessionModel {
    const local = this.localSession(session.id);
    if (local) return local;
    const model = new BookBotSessionModel(this, session.id, session);
    this.chats.set(session.id, model);
    return model;
  }

  loadSession = (id: string) => {
    if (this.loading) return;
    const local = this.localSession(id);
    if (local) {
      this.active = local;
      this.showChat();
      return;
    }
    return this.load(async () => {
      const response = await fetch(this.url(BOOK_BOT_SESSIONS, id));
      const result = response.ok ? parseBookBotSession(await response.json()) : null;
      if (!result || (id !== 'latest' && result.session?.id !== id)) throw new Error('Failed to load Bot conversation');
      this.context = result.context;
      this.active = result.session ? this.remember(result.session) : this.draft;
      this.history = false;
    });
  };

  newSession() {
    if (this.loading) return;
    const id = createBrowserUuid();
    return this.load(async () => {
      const response = await fetch(this.url(BOOK_BOT_SESSIONS, id), { method: 'POST' });
      const result = response.ok ? parseBookBotSession(await response.json()) : null;
      if (result?.session?.id !== id) throw new Error('Failed to create Bot session');
      this.context = result.context;
      this.active = this.remember(result.session);
      this.history = false;
    });
  }

  retry() { void this.retryLoad?.(); }

  private async load(action: () => Promise<void>) {
    if (this.loading) return;
    this.loading = true;
    this.loadError = false;
    this.retryLoad = () => this.load(action);
    try {
      const pending = action();
      this.emit();
      await pending;
      this.retryLoad = null;
    } catch {
      this.loadError = true;
    } finally {
      this.loading = false;
      this.emit();
    }
  }

  embeddedOutline(documentUrl: string) {
    this.refreshDocument(documentUrl);
    return this.outline ??= this.readEmbeddedOutline(documentUrl).catch(() => undefined);
  }

  private async readEmbeddedOutline(documentUrl: string) {
    if (this.context) {
      if (this.context.outline !== null) return undefined;
    } else {
      const { folder, filename, driveFileId } = this.book;
      if (await outlinesApi.getStored(folder, filename, driveFileId) !== null) return undefined;
    }
    const result = await readPdfOutlineFromUrl(documentUrl);
    return result.status === 'ok' ? result.entries : undefined;
  }

  refreshEdit(edit: NonNullable<BookBotTurn['edit']>, documentUrl: string) {
    switch (edit.change.kind) {
      case 'comment':
        publishBookCommentChange(this.book);
        viewerBookCommentsModel.reloadBook(this.book);
        break;
      case 'outline':
        if (documentUrl === this.documentUrl) {
          this.outline = Promise.resolve(undefined);
          if (this.context) this.context.outline = edit.change.entries;
        }
        publishWindowSyncMessage('book-outline.changed', this.book);
        break;
      case 'index-import':
      case 'index':
        void getBookIndexModel(this.book, pageRevisionFromUrl(documentUrl)).load();
        break;
      case 'ocr':
        this.refreshOcr(edit.change.page);
        break;
    }
  }

  refreshOcr(page: number) {
    if (pageOcrModel.target?.folder === this.book.folder && pageOcrModel.target.filename === this.book.filename &&
      pageOcrModel.target.page === page) pageOcrModel.checkPage();
  }
}

const bookBots = new Map<string, BookBotModel>();

export function getBookBotModel(book: BookBotBook) {
  const key = JSON.stringify([book.folder, book.filename, book.driveFileId]);
  let model = bookBots.get(key);
  if (!model) {
    model = new BookBotModel(book);
    bookBots.set(key, model);
  }
  return model;
}
