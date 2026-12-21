import {
  BOOK_BOT_PATH, BOOK_BOT_SESSIONS, parseBookBotSession, parseBookBotSessions,
  type BookBotBook, type BookBotSession, type BookBotSessionSummary, type BookBotTurn,
} from '../../../common/protocol/book-bot/index.js';
import type { BookOutlineEntry } from '../../../common/protocol/outlines/index.js';
import { outlinesApi } from '../../api/outlines.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { notifyBookContentChange, publishBookContentChange, subscribeBookContentChanges } from '../../model/bookContentEvents.js';
import { viewerPopupBookKey } from '../../model/viewerPopupGeometry.js';
import { readPdfOutlineFromUrl } from '../../viewer/readPdfOutlineFromUrl.js';
import { publishBookCommentChange } from '../book-comments/countModel.js';
import { BookBotSessionModel } from './sessionModel.js';
import type { BookBotViewerPort, ViewerCommandInput, ViewerPanelRequest } from './viewerCommands.js';
import type { ViewerOperation } from '../../../common/protocol/book-bot/operation.js';

export class BookBotModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private readonly bookQuery: URLSearchParams;
  private readonly draft: BookBotSessionModel;
  private readonly chats = new Map<string, BookBotSessionModel>();
  private sessions: BookBotSessionSummary[] = [];
  private historyRequest: Promise<void> | null = null;
  private historyDirty = false;
  private refreshAfterLoad = false;
  private loadingHistory = false;
  private retryLoad: (() => Promise<void>) | null = null;
  private outline: Promise<BookOutlineEntry[] | undefined> | null = null;
  private storedOutline: ReturnType<typeof outlinesApi.getStored> | null = null;
  private documentUrl = '';
  private viewerPort: BookBotViewerPort | null = null;
  private viewerBusy = false;
  private readonly panels = new Map<string, (args: ViewerPanelRequest) => boolean | Promise<boolean>>();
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

  connectViewer(port: BookBotViewerPort) {
    this.viewerPort = port;
    return () => { if (this.viewerPort === port) this.viewerPort = null; };
  }

  snapshotViewer() { return this.viewerPort?.snapshot(); }

  async executeViewer(operation: ViewerOperation, input: ViewerCommandInput) {
    if (!this.viewerPort || this.viewerBusy) return false;
    this.viewerBusy = true;
    try { return await this.viewerPort.execute(operation, input); }
    finally { this.viewerBusy = false; }
  }

  registerPanel(panel: string, open: (args: ViewerPanelRequest) => boolean | Promise<boolean>) {
    this.panels.set(panel, open);
    return () => { if (this.panels.get(panel) === open) this.panels.delete(panel); };
  }

  openPanel(panel: string, args: ViewerPanelRequest) { return this.panels.get(panel)?.(args) ?? false; }

  url(path: string, id?: string) {
    const query = new URLSearchParams(this.bookQuery);
    if (id) query.set('id', id);
    return `${BOOK_BOT_PATH}${path}?${query}`;
  }

  toggle(documentUrl: string) {
    if (this.open) { this.close(); return; }
    this.open = true;
    this.storedOutline = null;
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
    this.storedOutline = null;
    this.outline = null;
  }

  openSession(documentUrl: string, id: string): boolean {
    if (this.loading) return false;
    this.open = true;
    this.storedOutline = null;
    this.refreshDocument(documentUrl);
    void this.loadSession(id);
    return true;
  }

  async runConversationCommand(documentUrl: string, action: 'chat' | 'chat_history' | 'new', id?: string) {
    if (this.loading || (action === 'chat' && !id)) return false;
    this.open = true;
    this.refreshDocument(documentUrl);
    if (action === 'chat_history') await this.loadHistory();
    else if (action === 'new') await this.newSession();
    else await this.loadSession(id!);
    return !this.loadError;
  }

  showChat() {
    this.history = false;
    this.loadError = false;
    this.retryLoad = null;
    this.emit();
    this.active?.refresh();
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
    this.loadingHistory = true;
    await this.refreshHistory();
  });

  private refreshHistory() {
    this.historyDirty = true;
    return this.historyRequest ??= this.readHistory().finally(() => { this.historyRequest = null; });
  }

  private async readHistory() {
    while (this.historyDirty) {
      this.historyDirty = false;
      const response = await fetch(this.url(BOOK_BOT_SESSIONS), { signal: AbortSignal.timeout(15_000) });
      const result = response.ok ? parseBookBotSessions(await response.json()) : null;
      if (!result) throw new Error('Failed to load Bot sessions');
      if (!this.historyDirty) {
        this.sessions = result.sessions;
        if (this.loadingHistory && this.loadError) {
          this.loadError = false;
          this.retryLoad = null;
        }
        this.emit();
      }
    }
  }

  private refreshView(id?: string) {
    if (!this.open) return;
    if (this.loading) { this.refreshAfterLoad = true; return; }
    if (this.history) void this.refreshHistory().catch(() => {});
    else if (!id || this.active?.summary?.id === id) this.active?.refresh();
  }

  watchUpdates(documentUrl: string) {
    this.refreshDocument(documentUrl);
    const updates = new EventSource(this.url('/updates'));
    const resume = () => {
      this.storedOutline = null;
      this.refreshView();
    };
    updates.onmessage = (event: MessageEvent<string>) => {
      try {
        const change = JSON.parse(event.data);
        if (change?.type !== 'changed') return;
        if (typeof change.id === 'string') this.refreshView(change.id);
        else resume();
      } catch { /* A malformed event cannot refresh cached data. */ }
    };
    const unsubscribe = subscribeBookContentChanges(this.book, (kind) => {
      if (kind === 'outline') this.storedOutline = null;
    });
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    return () => {
      updates.close();
      unsubscribe();
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
    };
  }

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
      const response = await fetch(this.url(BOOK_BOT_SESSIONS, id), { signal: AbortSignal.timeout(15_000) });
      const result = response.ok ? parseBookBotSession(await response.json()) : null;
      if (!result || (id !== 'latest' && result.session?.id !== id)) throw new Error('Failed to load Bot conversation');
      this.active = result.session ? this.remember(result.session) : this.draft;
      this.active.loadUsage(result.usage);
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
      this.active = this.remember(result.session);
      this.active.loadUsage(result.usage);
      this.history = false;
    });
  }

  retry() { void this.retryLoad?.(); }

  private async load(action: () => Promise<void>) {
    if (this.loading) return;
    this.loading = true;
    this.loadingHistory = false;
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
      if (this.refreshAfterLoad) {
        this.refreshAfterLoad = false;
        this.refreshView();
      }
    }
  }

  async embeddedOutline(documentUrl: string) {
    this.refreshDocument(documentUrl);
    const { folder, filename, driveFileId } = this.book;
    while (documentUrl === this.documentUrl) {
      const lookup = this.storedOutline ??= outlinesApi.getStored(folder, filename, driveFileId);
      try {
        const stored = await lookup;
        if (this.storedOutline !== lookup) continue;
        if (stored !== null) return undefined;
        return this.outline ??= this.readEmbeddedOutline(documentUrl);
      } catch {
        if (this.storedOutline !== lookup) continue;
        this.storedOutline = null;
        return undefined;
      }
    }
  }

  private readEmbeddedOutline(documentUrl: string) {
    const reading = readPdfOutlineFromUrl(documentUrl).then(result => {
      if (result.status === 'ok') return result.entries;
      if (result.reason === 'error' && this.outline === reading) this.outline = null;
      return undefined;
    });
    return reading;
  }

  refreshEdit(edit: NonNullable<BookBotTurn['edit']>, receivedFromServer = false) {
    const changed = receivedFromServer ? notifyBookContentChange : publishBookContentChange;
    switch (edit.change.kind) {
      case 'comment':
        if (receivedFromServer) changed(this.book, 'comments');
        else publishBookCommentChange(this.book);
        break;
      case 'outline':
        this.storedOutline = null;
        changed(this.book, 'outline');
        break;
      case 'index-reset':
      case 'index-import':
      case 'index':
        changed(this.book, 'index');
        break;
    }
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
