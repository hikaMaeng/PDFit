import {
  BOOK_BOT_EDITS, BOOK_BOT_IMAGE_LIMIT, BOOK_BOT_IMAGE_BYTES, BOOK_BOT_PATH, BOOK_BOT_PROGRESS_HEADER, BOOK_BOT_PROGRESS_VERSION,
  BOOK_BOT_SESSIONS, BOOK_BOT_TURNS, BOOK_BOT_STREAM_TYPE, isBookBotImageType, parseBookBotSession, parseBookBotSessions,
  parseBookBotStreamEvent, type BookBotImage, type BookBotTurn,
  type BookBotBook, type BookBotContext, type BookBotProgress, type BookBotQuestion, type BookBotSession, type BookBotSessionSummary,
} from '../../../common/protocol/book-bot/index.js';
import { readServerSentData } from '../../../common/protocol/server-sent-data.js';
import { BOOK_BOT_TOOL_LIMIT, type BookBotToolActivity } from '../../../common/protocol/book-bot/toolActivity.js';
import type { BookBotTranscriptPart } from '../../../common/protocol/book-bot/transcript.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { outlinesApi } from '../../api/outlines.js';
import { viewerPopupBookKey } from '../../model/viewerPopupGeometry.js';
import { readPdfOutlineFromUrl } from '../../viewer/readPdfOutlineFromUrl.js';
import type { BookOutlineEntry } from '../../../common/protocol/outlines/index.js';
import { pageRevisionFromUrl, pageRevisionHeaders } from '../../api/pageRevision.js';
import { pageOcrModel } from '../../model/pageOcr.js';
import { getBookIndexModel } from '../../model/book-index/model.js';
import { publishBookCommentChange } from '../book-comments/countModel.js';
import { viewerBookCommentsModel } from '../book-comments/model.js';
import { publishWindowSyncMessage } from '../../model/windowSync.js';

type Phase = 'ready' | 'loading' | 'sending' | 'applying';
type Failure = 'load' | 'send' | 'settings' | 'conflict' | 'image';

async function readTurnStream(response: Response, events: {
  delta(text: string): void;
  progress(progress: BookBotProgress): void;
  tool(activity: BookBotToolActivity): void;
  part(part: BookBotTranscriptPart): void;
}) {
  if (!response.body) throw new Error('Missing Bot stream');
  for await (const frame of readServerSentData(response.body)) {
    const event = parseBookBotStreamEvent(JSON.parse(frame));
    if (!event) throw new Error('Invalid Bot stream event');
    if (event.type === 'delta') events.delta(event.text);
    else if (event.type === 'part') events.part(event.part);
    else if (event.type === 'progress') events.progress(event);
    else if (event.type === 'tool') {
      const { type: _, ...activity } = event;
      events.tool(activity);
    }
    else return event;
  }
  throw new Error('Bot stream ended before saving');
}

class BookBotModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private readonly bookQuery: URLSearchParams;
  private attempted: BookBotQuestion | null = null;
  private retryLoad: (() => Promise<void>) | null = null;
  private outline: Promise<BookOutlineEntry[] | undefined> | null = null;
  private context: BookBotContext | undefined;
  private documentUrl = '';
  readonly popupBookKey: string;

  open = false;
  history = false;
  phase: Phase = 'ready';
  error: Failure | null = null;
  session: BookBotSession | null = null;
  sessions: BookBotSessionSummary[] = [];
  draft = '';
  pending = '';
  pendingTurnId: string | null = null;
  readonly pendingParts: BookBotTranscriptPart[] = [];
  partVersion = 0;
  progress: BookBotProgress | null = null;
  images: BookBotImage[] = [];
  readingImages = false;
  imageError = false;
  applyingTurnId: string | null = null;
  editErrors = new Map<string, 'conflict' | 'failed'>();

  get canSend() {
    return this.phase === 'ready' && !this.readingImages && this.error !== 'load' && (!!this.draft.trim() || this.images.length > 0);
  }

  constructor(private readonly book: BookBotBook) {
    this.popupBookKey = viewerPopupBookKey(book);
    this.bookQuery = new URLSearchParams({ folder: book.folder, filename: book.filename });
    if (book.driveFileId) this.bookQuery.set('driveFileId', book.driveFileId);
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

  private url(path: string, id?: string) {
    const query = new URLSearchParams(this.bookQuery);
    if (id) query.set('id', id);
    return `${BOOK_BOT_PATH}${path}?${query}`;
  }

  watchSession(id: string) {
    const updates = new EventSource(this.url('/updates', id));
    let latest = 0;
    updates.onmessage = async () => {
      const version = ++latest;
      try {
        const response = await fetch(this.url(BOOK_BOT_SESSIONS, id));
        const result = response.ok ? parseBookBotSession(await response.json()) : null;
        if (latest === version && this.phase === 'ready' && this.session?.id === id && result?.session) {
          const previous = new Map(this.session.turns.map(turn => [turn.id, turn]));
          for (const turn of result.session.turns) {
            if (!turn.scanNotice) continue;
            if (turn.edit?.applied && !previous.get(turn.id)?.edit?.applied) this.refreshEdit(turn.edit, this.documentUrl);
            if (turn.scanNotice.ok && !previous.has(turn.id) && pageOcrModel.target?.folder === this.book.folder &&
              pageOcrModel.target.filename === this.book.filename && pageOcrModel.target.page === turn.scanNotice.page) pageOcrModel.checkPage();
          }
          this.session = result.session;
          this.emit();
        }
      } catch { /* The next session update or reopening reloads the conversation. */ }
    };
    return () => { latest++; updates.close(); };
  }

  toggle(documentUrl: string) {
    if (this.open) { this.close(); return; }
    this.open = true;
    this.history = false;
    this.outline = null;
    this.documentUrl = documentUrl;
    if (this.phase === 'ready') {
      // Replay an uncertain send after reopening without replacing its session or operation ID.
      if (this.attempted) this.emit();
      else void this.loadSession('latest');
    } else this.emit();
  }

  close() {
    this.open = false;
    this.emit();
  }

  refreshDocument(url: string) {
    if (!this.open || url === this.documentUrl || this.phase !== 'ready') return;
    this.documentUrl = url;
    this.outline = null;
    this.attempted = null;
    void this.loadSession(this.session?.id ?? 'latest');
  }

  openSession(documentUrl: string, id: string): boolean {
    if (this.phase !== 'ready' || this.readingImages) return false;
    this.open = true;
    this.history = false;
    this.outline = null;
    this.documentUrl = documentUrl;
    void this.loadSession(id);
    return true;
  }

  edit(text: string) {
    if (this.phase !== 'ready') return;
    this.draft = text;
    if (text.trim() !== this.attempted?.question) this.attempted = null;
    this.emit();
  }

  async addImages(files: File[]) {
    if (this.phase !== 'ready' || this.readingImages || !files.length) return;
    this.imageError = false;
    if (this.error === 'image') this.error = null;
    this.readingImages = true;
    this.emit();
    try {
      for (const file of files) {
        const { type } = file;
        if (!isBookBotImageType(type) || !file.size || file.size > BOOK_BOT_IMAGE_BYTES || this.images.length >= BOOK_BOT_IMAGE_LIMIT) {
          this.imageError = true;
          continue;
        }
        try {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = reader.onabort = () => reject(new Error('Image read failed'));
            reader.readAsDataURL(file);
          });
          this.images.push({ name: file.name.slice(0, 200).trim() || `${this.images.length + 1}.${type.slice(6)}`, mimeType: type,
            base64: dataUrl.slice(dataUrl.indexOf(',') + 1) });
          this.attempted = null;
        } catch { this.imageError = true; }
      }
    } finally {
      this.readingImages = false;
      this.emit();
    }
  }

  removeImage(index: number) {
    if (this.phase !== 'ready' || this.readingImages) return;
    this.images.splice(index, 1);
    this.imageError = false;
    if (this.error === 'image') this.error = null;
    this.attempted = null;
    this.emit();
  }

  async applyEdit(turn: BookBotTurn, documentUrl: string) {
    const session = this.session;
    const edit = turn.edit;
    if (!session || !edit || edit.applied || this.phase !== 'ready' || this.readingImages) return;
    this.phase = 'applying';
    this.applyingTurnId = turn.id;
    this.editErrors.delete(turn.id);
    this.emit();
    try {
      const response = await fetch(this.url(BOOK_BOT_EDITS), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, turnId: turn.id }) });
      if (!response.ok) {
        this.editErrors.set(turn.id, response.status === 409 ? 'conflict' : 'failed');
        return;
      }
      const refreshed = await fetch(this.url(BOOK_BOT_SESSIONS, session.id));
      const result = refreshed.ok ? parseBookBotSession(await refreshed.json()) : null;
      if (!result?.session) throw new Error('Could not reload the saved Bot edit');
      this.session = result.session;
      this.refreshEdit(edit, documentUrl);
    } catch {
      this.editErrors.set(turn.id, 'failed');
    } finally {
      this.phase = 'ready';
      this.applyingTurnId = null;
      this.emit();
    }
  }

  private refreshEdit(edit: NonNullable<BookBotTurn['edit']>, documentUrl: string) {
    const { folder, filename } = this.book;
    switch (edit.change.kind) {
      case 'comment':
        publishBookCommentChange(this.book);
        viewerBookCommentsModel.reloadBook(this.book);
        break;
      case 'outline':
        this.outline = Promise.resolve(undefined);
        if (this.context) this.context.outline = edit.change.entries;
        publishWindowSyncMessage('book-outline.changed', this.book);
        break;
      case 'index-import':
      case 'index':
        void getBookIndexModel(this.book, pageRevisionFromUrl(documentUrl)).load();
        break;
      case 'ocr':
        if (pageOcrModel.target?.folder === folder && pageOcrModel.target.filename === filename &&
          pageOcrModel.target.page === edit.change.page) pageOcrModel.checkPage();
        break;
    }
  }

  private clearDraft() {
    this.draft = '';
    this.pending = '';
    this.images = [];
    this.imageError = false;
    this.pendingTurnId = null;
    this.pendingParts.length = 0;
  }

  private updatePart(part: BookBotTranscriptPart) {
    const index = this.pendingParts.findIndex((entry) => entry.index >= part.index);
    if (index === -1) this.pendingParts.push(part);
    else {
      const previous = this.pendingParts[index];
      if (previous.index !== part.index) this.pendingParts.splice(index, 0, part);
      else if (part.kind !== 'tool' && previous.kind === part.kind) previous.text += part.text;
      else this.pendingParts[index] = part;
    }
    this.partVersion += 1;
    this.emit();
  }

  showChat() {
    this.history = false;
    this.error = null;
    this.emit();
  }

  loadHistory = () => this.load(async () => {
    this.history = true;
    const response = await fetch(this.url(BOOK_BOT_SESSIONS));
    const result = response.ok ? parseBookBotSessions(await response.json()) : null;
    if (!result) throw new Error('Failed to load Bot sessions');
    this.sessions = result.sessions;
  });

  loadSession = (id: string) => this.load(async () => {
    const response = await fetch(this.url(BOOK_BOT_SESSIONS, id));
    const result = response.ok ? parseBookBotSession(await response.json()) : null;
    if (!result) throw new Error('Failed to load Bot conversation');
    if (id !== 'latest' || result.session?.id !== this.session?.id) this.clearDraft();
    this.session = result.session;
    this.context = result.context;
    this.outline ??= this.readEmbeddedOutline(this.documentUrl).catch(() => undefined);
    this.attempted = null;
    this.history = false;
  });

  newSession() {
    const id = createBrowserUuid();
    return this.load(async () => {
      const response = await fetch(this.url(BOOK_BOT_SESSIONS, id), { method: 'POST' });
      const result = response.ok ? parseBookBotSession(await response.json()) : null;
      if (!result?.session) throw new Error('Failed to create Bot session');
      this.session = result.session;
      this.context = result.context;
      this.outline ??= this.readEmbeddedOutline(this.documentUrl).catch(() => undefined);
      this.clearDraft();
      this.attempted = null;
      this.history = false;
    });
  }

  retry() { void this.retryLoad?.(); }

  private async load(action: () => Promise<void>) {
    if (this.phase !== 'ready' || this.readingImages) return;
    this.phase = 'loading';
    this.error = null;
    this.retryLoad = () => this.load(action);
    this.emit();
    try {
      await action();
      this.retryLoad = null;
    } catch {
      this.error = 'load';
    } finally {
      this.phase = 'ready';
      this.emit();
    }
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

  private async handleConflict(input: BookBotQuestion) {
    this.error = 'conflict';
    if (!input.sessionId) return;
    const refreshed = await fetch(this.url(BOOK_BOT_SESSIONS, input.sessionId));
    const result = refreshed.ok ? parseBookBotSession(await refreshed.json()) : null;
    if (!result?.session || result.session.turns.length === input.revision) return;
    this.session = result.session;
    if (result.session.turns.some((turn) => turn.id === input.turnId)) this.clearDraft();
    this.attempted = null;
  }

  async send(documentUrl: string, currentPage?: number) {
    const question = this.draft.trim();
    if (!this.canSend) return;
    const input: BookBotQuestion = this.attempted ?? {
      question, sessionId: this.session?.id ?? null, turnId: createBrowserUuid(),
      revision: this.session?.turns.length ?? 0, currentPage, images: this.images.length ? [...this.images] : undefined,
    };
    this.attempted = input;
    this.pending = question;
    this.pendingParts.length = 0;
    this.pendingTurnId = input.turnId;
    this.progress = { phase: 'preparing' };
    this.phase = 'sending';
    this.error = null;
    this.emit();
    try {
      const outline = this.outline ??= this.readEmbeddedOutline(documentUrl).catch(() => undefined);
      input.embeddedOutline = await outline;
      const response = await fetch(this.url(BOOK_BOT_TURNS), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: BOOK_BOT_STREAM_TYPE, [BOOK_BOT_PROGRESS_HEADER]: BOOK_BOT_PROGRESS_VERSION,
          ...pageRevisionHeaders(pageRevisionFromUrl(documentUrl)) },
        body: JSON.stringify(input),
      });
      if (response.status === 503) { this.error = 'settings'; return; }
      if (response.status === 409) { await this.handleConflict(input); return; }
      if (response.status === 400 && input.images?.length) { this.error = 'image'; return; }
      if (!response.ok) throw new Error('Failed to send Bot message');
      if (response.headers.get('content-type')?.split(';', 1)[0] === BOOK_BOT_STREAM_TYPE) {
        const event = await readTurnStream(response, {
          delta: (text) => this.updatePart({ kind: 'text', index: BOOK_BOT_TOOL_LIMIT, text }),
          part: (part) => this.updatePart(part),
          progress: (progress) => { this.progress = progress; this.emit(); },
          tool: (activity) => this.updatePart({ ...activity, kind: 'tool', index: activity.step - 1 }),
        });
        if (event.type === 'error') {
          if (event.status === 409) { await this.handleConflict(input); return; }
          throw new Error('Failed to complete Bot message');
        }
        if (event.turn.id !== input.turnId || (input.sessionId !== null && event.session.id !== input.sessionId)) {
          throw new Error('Bot stream confirmed a different turn');
        }
        if (!event.partsDeferred && event.revision === input.revision + 1) {
          this.session = { ...event.session, turns: [...(this.session?.turns ?? []), event.turn] };
        } else {
          const refreshed = await fetch(this.url(BOOK_BOT_SESSIONS, event.session.id));
          const result = refreshed.ok ? parseBookBotSession(await refreshed.json()) : null;
          if (!result?.session) throw new Error('Could not reload the saved Bot session');
          this.session = result.session;
        }
      } else {
        const result = parseBookBotSession(await response.json());
        if (!result?.session) throw new Error('Failed to send Bot message');
        this.session = result.session;
      }
      const edit = this.session.turns.find(turn => turn.id === input.turnId)?.edit;
      if (edit?.applied) this.refreshEdit(edit, documentUrl);
      this.clearDraft();
      this.attempted = null;
    } catch {
      this.error = 'send';
    } finally {
      this.progress = null;
      this.phase = 'ready';
      this.emit();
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
