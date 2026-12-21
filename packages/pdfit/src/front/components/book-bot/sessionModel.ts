import { accountScopedName } from '../../model/browserAccount.js';
import {
  BOOK_BOT_EDITS, BOOK_BOT_IMAGE_LIMIT, BOOK_BOT_IMAGE_BYTES, BOOK_BOT_PROGRESS_HEADER, BOOK_BOT_PROGRESS_VERSION,
  BOOK_BOT_SESSIONS, BOOK_BOT_TURNS, BOOK_BOT_STREAM_TYPE, isBookBotImageType, parseBookBotSession,
  lastBookBotUsage, parseBookBotStreamEvent, type BookBotUsage, type BookBotImage, type BookBotTurn,
  type BookBotProgress, type BookBotQuestion, type BookBotSession, type BookBotSessionSummary,
} from '../../../common/protocol/book-bot/index.js';
import { readServerSentData } from '../../../common/protocol/server-sent-data.js';
import { BOOK_BOT_TOOL_LIMIT, type BookBotToolActivity } from '../../../common/protocol/book-bot/toolActivity.js';
import type { BookBotTranscriptPart } from '../../../common/protocol/book-bot/transcript.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { pageRevisionFromUrl, pageRevisionHeaders } from '../../api/pageRevision.js';
import type { BookBotModel } from './model.js';
import type { ViewerCommandInput } from './viewerCommands.js';
import { viewerOperationDefinition } from '../../../common/protocol/book-bot/operation.js';

type Phase = 'ready' | 'sending' | 'applying';
type Failure = 'send' | 'settings' | 'conflict' | 'image' | 'ideaSource';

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

export class BookBotSessionModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private logVersion = 0;
  private controlsVersion = 0;
  private operation = 0;
  private refreshing = false;
  private needsRefresh = false;
  private attempted: { input: BookBotQuestion; documentUrl: string } | null = null;
  private readonly draftCreatedAt = new Date().toISOString();

  phase: Phase = 'ready';
  error: Failure | null = null;
  draft = '';
  pending = '';
  pendingTurnId: string | null = null;
  readonly pendingParts: BookBotTranscriptPart[] = [];
  partVersion = 0;
  progress: BookBotProgress | null = null;
  private pendingUsage?: BookBotUsage;
  private savedUsage?: BookBotUsage;
  getUsage = () => this.pendingUsage ?? this.savedUsage;

  loadUsage(usage?: BookBotUsage) {
    this.savedUsage = usage ?? lastBookBotUsage(this.session?.turns ?? []);
    this.emit('usage');
  }
  images: BookBotImage[] = [];
  readingImages = false;
  imageError = false;
  applyingTurnId: string | null = null;
  editErrors = new Map<string, 'conflict' | 'failed'>();
  private readonly viewerAttempts = new Map<string, ViewerCommandInput>();
  private readonly executedViewerCommands = new Set<string>();

  viewerApplied(id: string) {
    if (this.executedViewerCommands.has(id)) return true;
    try { return window.sessionStorage.getItem(accountScopedName('pdfit.bot.viewer.' + id)) === 'applied'; }
    catch { return false; }
  }

  async executeViewerTurn(turn: BookBotTurn, source?: Pick<ViewerCommandInput, 'images' | 'selectedText'>) {
    const edit = turn.edit;
    if (!edit || edit.change.kind !== 'operation' || !edit.viewerRevision || this.viewerApplied(turn.id)) return;
    if (viewerOperationDefinition(edit.change.operation.domain, edit.change.operation.action)?.scope !== 'viewer') return;
    if (source) {
      const operation = edit.change.operation;
      this.viewerAttempts.set(turn.id, {
        ...(operation.domain === 'pdf_document' && ['edit', 'set_cover'].includes(operation.action) &&
          operation.args.attachment !== undefined && { images: source.images }),
        ...(operation.domain === 'pdf_document' && operation.action === 'copy' && { selectedText: source.selectedText }),
      });
    }
    this.applyingTurnId = turn.id;
    this.editErrors.delete(turn.id);
    this.emit();
    try {
      if (!await this.owner.executeViewer(edit.change.operation, { ...this.viewerAttempts.get(turn.id), revision: edit.viewerRevision })) {
        this.editErrors.set(turn.id, 'failed');
        return;
      }
      this.executedViewerCommands.add(turn.id);
      this.viewerAttempts.delete(turn.id);
      try { window.sessionStorage.setItem(accountScopedName('pdfit.bot.viewer.' + turn.id), 'applied'); }
      catch { /* Status remains available in the live viewer session. */ }
    } catch {
      this.editErrors.set(turn.id, 'failed');
    } finally {
      this.applyingTurnId = null;
      this.emit();
    }
  }

  get canSend() {
    return this.phase === 'ready' && !this.readingImages && (!!this.draft.trim() || this.images.length > 0);
  }

  constructor(private readonly owner: BookBotModel, readonly key: string, public session: BookBotSession | null = null) {
    this.savedUsage = lastBookBotUsage(session?.turns ?? []);
  }

  get summary(): BookBotSessionSummary | null {
    if (this.session?.title) return this.session;
    const title = this.attempted?.input.question || this.draft.trim() || null;
    if (this.session) return { id: this.session.id, createdAt: this.session.createdAt, title };
    if (!this.attempted && !this.draft && !this.images.length && !this.readingImages) return null;
    return { id: this.attempted?.input.turnId ?? this.key, title, createdAt: this.draftCreatedAt };
  }

  dismissError = () => {
    this.error = null;
    this.emit();
  };

  dismissImageError = () => {
    this.imageError = false;
    this.emit();
  };

  private setSession(session: BookBotSession, usage?: BookBotUsage) {
    const previous = this.session;
    // Focus and SSE can replay the same history. Only a new answer proves recovery.
    if (this.phase === 'ready' && (this.attempted || this.error)) {
      const answered = new Set(previous?.turns.filter(turn => turn.answer).map(turn => turn.id));
      const replies = session.turns.filter(turn => turn.answer && !turn.scanNotice && !answered.has(turn.id));
      if (replies.length) {
        const input = this.attempted?.input;
        if (input && replies.some(turn => turn.id === input.turnId)) {
          if (input.idea) this.clearPending();
          else this.clearDraft();
        } else {
          // Another tab advanced the revision. Keep unsent text and attachments.
          this.clearPending();
        }
        this.attempted = null;
        if (this.error === 'send' || this.error === 'settings') this.error = null;
      }
    }
    this.session = session;
    this.savedUsage = usage ?? lastBookBotUsage(session.turns) ?? this.savedUsage;
    if (this.editErrors.size) {
      for (const turn of session.turns) {
        if (turn.edit?.applied) this.editErrors.delete(turn.id);
      }
    }
    this.emit();
    if (previous?.id !== session.id || previous.title !== session.title) this.owner.sessionChanged();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getVersion = () => this.version;

  // Draft keystrokes and streamed deltas affect disjoint parts of the chat.
  getLogVersion = () => this.logVersion;
  getControlsVersion = () => this.controlsVersion;
  getDraft = () => this.draft;

  private emit(change?: 'draft' | 'stream' | 'usage') {
    if (change !== 'draft' && change !== 'usage') this.logVersion += 1;
    if (!change) this.controlsVersion += 1;
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }

  refresh() {
    this.needsRefresh = true;
    void this.flushRefresh();
  }

  private async flushRefresh() {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      while (this.needsRefresh && this.phase === 'ready') {
        this.needsRefresh = false;
        const previous = this.session;
        const sessionId = previous?.id ?? this.attempted?.input.turnId;
        if (!sessionId) return;
        const operation = this.operation;
        try {
          const response = await fetch(this.owner.url(BOOK_BOT_SESSIONS, sessionId), { signal: AbortSignal.timeout(15_000) });
          const result = response.ok ? parseBookBotSession(await response.json()) : null;
          if (this.operation !== operation) this.needsRefresh = true;
          if (this.needsRefresh || result?.session?.id !== sessionId) continue;
          const applied = new Set(previous?.turns.filter(turn => turn.edit?.applied).map(turn => turn.id));
          this.setSession(result.session, result.usage);
          for (const turn of result.session.turns) {
            if (turn.edit?.applied && !applied.has(turn.id)) this.owner.refreshEdit(turn.edit, true);
          }
        } catch { /* Keep the transcript until the next session update or reopening. */ }
      }
    } finally {
      this.refreshing = false;
    }
  }

  edit(text: string) {
    if (this.phase !== 'ready' || this.draft === text) return;
    this.draft = text;
    const previous = this.attempted;
    if (text.trim() !== previous?.input.question) this.attempted = null;
    // Editing a failed retry can also clear its pending image labels.
    this.emit(previous && !this.attempted && this.pendingTurnId ? undefined : 'draft');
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
      if (!this.session) this.owner.sessionChanged();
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

  async applyEdit(turn: BookBotTurn) {
    const session = this.session;
    const edit = turn.edit;
    if (!session || !edit || edit.applied || this.phase !== 'ready' || this.readingImages) return;
    this.operation += 1;
    this.phase = 'applying';
    this.applyingTurnId = turn.id;
    this.editErrors.delete(turn.id);
    this.emit();
    try {
      const response = await fetch(this.owner.url(BOOK_BOT_EDITS), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, turnId: turn.id }) });
      if (!response.ok) {
        this.editErrors.set(turn.id, response.status === 409 ? 'conflict' : 'failed');
        return;
      }
      this.owner.refreshEdit(edit);
      const refreshed = await fetch(this.owner.url(BOOK_BOT_SESSIONS, session.id));
      const result = refreshed.ok ? parseBookBotSession(await refreshed.json()) : null;
      if (result?.session?.id !== session.id) throw new Error('Could not reload the saved Bot edit');
      this.setSession(result.session);
    } catch {
      this.editErrors.set(turn.id, 'failed');
    } finally {
      this.phase = 'ready';
      this.applyingTurnId = null;
      this.emit();
      void this.flushRefresh();
    }
  }

  get pendingImageNames() {
    return this.attempted?.input.images?.map(({ name }) => name);
  }

  private clearPending() {
    this.pending = '';
    this.pendingTurnId = null;
    this.pendingParts.length = 0;
  }

  private clearDraft() {
    this.draft = '';
    this.images = [];
    this.imageError = false;
    this.clearPending();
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
    this.emit('stream');
  }

  private async handleConflict(input: BookBotQuestion) {
    this.error = 'conflict';
    const sessionId = input.sessionId ?? input.turnId;
    const refreshed = await fetch(this.owner.url(BOOK_BOT_SESSIONS, sessionId));
    const result = refreshed.ok ? parseBookBotSession(await refreshed.json()) : null;
    if (result?.session?.id !== sessionId || result.session.turns.length === input.revision) return;
    if (result.session.turns.some((turn) => turn.id === input.turnId)) {
      if (input.idea) this.clearPending();
      else this.clearDraft();
      this.error = null;
    }
    this.attempted = null;
    this.setSession(result.session);
  }

  async send(documentUrl: string, currentPage: number | undefined, language: string, ideaRequest?: string) {
    const idea = ideaRequest !== undefined;
    if (idea ? (!currentPage || this.phase !== 'ready' || this.readingImages) : !this.canSend) return;
    const question = ideaRequest ?? this.draft.trim();
    const attempt = this.attempted;
    const retry = attempt?.documentUrl === documentUrl && attempt.input.idea === (idea ? true : undefined) &&
      (!idea || (attempt.input.currentPage === currentPage && attempt.input.question === question));
    const input: BookBotQuestion = retry ? attempt.input : {
      question, sessionId: this.session?.id ?? null, turnId: createBrowserUuid(),
      revision: this.session?.turns.length ?? 0, currentPage, language,
      ...(idea ? { idea: true } : {
        images: this.images.length ? [...this.images] : undefined,
        ...this.owner.snapshotViewer(),
      }),
    };
    this.attempted = { input, documentUrl };
    this.pending = question;
    this.pendingParts.length = 0;
    this.pendingTurnId = input.turnId;
    this.progress = { phase: 'preparing' };
    this.operation += 1;
    this.phase = 'sending';
    this.error = null;
    this.emit();
    try {
      input.embeddedOutline = await this.owner.embeddedOutline(documentUrl);
      const response = await fetch(this.owner.url(BOOK_BOT_TURNS), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: BOOK_BOT_STREAM_TYPE, [BOOK_BOT_PROGRESS_HEADER]: BOOK_BOT_PROGRESS_VERSION,
          ...pageRevisionHeaders(pageRevisionFromUrl(documentUrl)) },
        body: JSON.stringify(input),
      });
      if (response.status === 422 && input.idea) { this.error = 'ideaSource'; return; }
      if (response.status === 503) { this.error = 'settings'; return; }
      if (response.status === 409) { await this.handleConflict(input); return; }
      if (response.status === 400 && input.images?.length) { this.error = 'image'; return; }
      if (!response.ok) throw new Error('Failed to send Bot message');
      let saved: BookBotSession;
      if (response.headers.get('content-type')?.split(';', 1)[0] === BOOK_BOT_STREAM_TYPE) {
        const event = await readTurnStream(response, {
          delta: (text) => this.updatePart({ kind: 'text', index: BOOK_BOT_TOOL_LIMIT, text }),
          part: (part) => this.updatePart(part),
          progress: (progress) => {
            if (progress.phase === 'generating' && progress.usage) this.pendingUsage = progress.usage;
            this.progress = progress;
            this.emit('stream');
          },
          tool: (activity) => this.updatePart({ ...activity, kind: 'tool', index: activity.step - 1 }),
        });
        if (event.type === 'error') {
          if (event.status === 422 && input.idea) { this.error = 'ideaSource'; return; }
          if (event.status === 409) { await this.handleConflict(input); return; }
          throw new Error('Failed to complete Bot message');
        }
        if (event.turn.id !== input.turnId || event.session.id !== (input.sessionId ?? input.turnId)) {
          throw new Error('Bot stream confirmed a different turn');
        }
        if (!event.partsDeferred && event.revision === input.revision + 1) {
          saved = { ...event.session, turns: [...(this.session?.turns ?? []), event.turn] };
        } else {
          const refreshed = await fetch(this.owner.url(BOOK_BOT_SESSIONS, event.session.id));
          const result = refreshed.ok ? parseBookBotSession(await refreshed.json()) : null;
          if (!result?.session) throw new Error('Could not reload the saved Bot session');
          saved = result.session;
        }
      } else {
        const result = parseBookBotSession(await response.json());
        if (!result?.session) throw new Error('Failed to send Bot message');
        saved = result.session;
      }
      const turn = saved.turns.find(turn => turn.id === input.turnId);
      if (saved.id !== (input.sessionId ?? input.turnId) || !turn) throw new Error('Bot response confirmed a different turn');
      if (turn.edit?.applied) this.owner.refreshEdit(turn.edit);
      if (input.idea) this.clearPending();
      else this.clearDraft();
      this.attempted = null;
      this.setSession(saved);
      if (turn.edit?.viewerRevision) await this.executeViewerTurn(turn, input);
    } catch {
      this.error = 'send';
    } finally {
      this.progress = null;
      this.pendingUsage = undefined;
      this.phase = 'ready';
      this.emit();
      void this.flushRefresh();
    }
  }
}
