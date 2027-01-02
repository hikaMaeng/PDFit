import { Emitter } from '../../../model/page-translation/Emitter.js';
import { readServerSentData } from '../../../../common/protocol/server-sent-data.js';
import {
  ROBO_MESSAGES, isRoboId, isRoboRedraft, parseRoboHistory, parseRoboMessage, type RoboMessage, type RoboInput,
} from '../../../../common/protocol/book-bot/robo.js';
import {
  ROBO_EVENTS, ROBO_EVENT_BATCH, ROBO_GUIDE_LIMIT, ROBO_GUIDE_TARGETS, ROBO_NOTE_LIMIT, ROBO_REASONS, parseRoboGuideInput,
  type RoboEventInput, type RoboEventsRequest, type RoboGuideInput, type RoboRating, type RoboReason,
} from '../../../../common/protocol/book-bot/roboFeedback.js';
import { BOOK_BOT_PATH } from '../../../../common/protocol/book-bot/index.js';
import { RoboCardModel } from '../../../model/roboCard.js';
import { bookCommentUrl, parseBookComment, type CommentBook } from '../../../../common/protocol/book-comments/index.js';
import { createBrowserUuid } from '../../../browserUuid.js';
import { localPageRevision, pageRevisionHeaders } from '../../../api/pageRevision.js';
import { viewerStateApi } from '../../../api/viewerState.js';
import { publishBookCommentChange } from '../../book-comments/countModel.js';

const DISPLAY = 60_000;
// The server sends a comment every 15 seconds, including while queued for a model.
const GENERATION_SILENCE = 60_000;
const SEEN_MIN = 1_500;
const PANEL_IDLE = 20_000;
const UNDO_WINDOW = 10_000;
const SEND_DELAY = 800;
const SEND_RETRIES = [2_000, 8_000, 30_000];
const OUTBOX_LIMIT = 200;
const reasonsFor = (value: RoboRating | 0): readonly RoboReason[] => value === 1 ? ROBO_REASONS.good : value === -1 ? ROBO_REASONS.bad : [];
type RoboEvent = RoboEventInput extends infer E ? E extends RoboEventInput ? Omit<E, 'key' | 'messageId'> : never : never;
export type RoboFeedback = { value: RoboRating; reasons: RoboReason[]; note?: string; thanked: boolean };

export type SaveRoboComment = (message: RoboMessage, id: string) => Promise<void>;

export function roboCommentWriter(book: CommentBook, request: typeof fetch = fetch): SaveRoboComment {
  return async ({ id: roboId, page, text, quiz }, id) => {
    const revision = await localPageRevision(book.folder, book.filename, AbortSignal.timeout(15_000));
    const response = await request(`${bookCommentUrl(book)}&id=${id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...pageRevisionHeaders(revision) },
      body: JSON.stringify({ body: text, referencePages: [page], roboId, ...(quiz ? { quiz } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok || !parseBookComment(await response.json())) throw new Error('Unable to save book comment.');
    publishBookCommentChange(book);
  };
}

export class RoboModel extends Emitter {
  private messages: RoboMessage[] = [];
  private selected?: number;
  private cursor = -1;
  private shown = -1;
  private more = false;
  private loadingOlder = false;
  private loaded = false;
  private hasShownMessage = false;
  private tabVisible = false;
  private folded: boolean;
  private generation?: AbortController;
  private running = false;
  private input?: RoboInput;
  private settleAt = 0;
  private manual = false;
  private paused = false;
  private depth: 1 | 2 | 3 = 2;
  private length: 1 | 2 | 3 = 2;
  get waitingToRetry() { return this.paused; }
  get waitingForFirstMessage() { return this.loaded && !this.hasShownMessage && !this.waitingToRetry; }
  get generating() { return this.loaded && !!this.generation && !this.generation.signal.aborted; }
  retryPage() {
    if (this.current || !this.waitingToRetry) return;
    this.refresh(true);
  }
  preference(key: 'depth' | 'length') { return this[key]; }
  configure(key: 'depth' | 'length', value: 1 | 2 | 3) {
    this[key] = value;
    this.refresh();
  }
  private refresh(manual = false, delay = 0) {
    this.manual = manual;
    this.settleAt = performance.now() + delay;
    this.paused = false;
    clearTimeout(this.wake);
    this.generation?.abort();
    // Discard only the unseen prefetch. It never acquires a watch or a reader event.
    if (this.messages.length > this.shown + 1) {
      clearTimeout(this.timer);
      this.messages.splice(this.shown + 1);
    }
    this.emit();
    void this.generate();
  }
  private remaining = DISPLAY;
  private since = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private wake?: ReturnType<typeof setTimeout>;
  // Key: robot message id; the value is the comment id to reuse until that save succeeds.
  // Bounded by the messages held for this book and cleared on success.
  private readonly commentIds = new Map<string, string>();
  private readonly saving = new Set<string>();
  private readonly failed = new Set<string>();
  // The reaction row under the bubble that was just rated. One at a time, for the shown bubble only. Cleared when another
  // bubble is shown, the rating is cleared, or PANEL_IDLE passes with the note field empty and unfocused.
  private panel?: RoboFeedback;
  private panelTimer?: ReturnType<typeof setTimeout>;
  private noteHeld = false;
  // The last dismissed bubble. One slot; cleared by undo, the next dismissal or UNDO_WINDOW.
  private removed?: { message: RoboMessage; index: number };
  private undoTimer?: ReturnType<typeof setTimeout>;
  // Visible time of one display of a bubble. Replaced by every `show`; `sent` keeps a display from being counted twice.
  private watch?: { id: string; ms: number; since?: number; sent: boolean };
  // Key: robot message id; quiz answers pressed in this tab, the bot's included. Bounded by the messages held, never cleared.
  private readonly attempts = new Map<string, number>();
  // Reactions the server has not confirmed, oldest first. Bounded by OUTBOX_LIMIT (the oldest `seen` goes first);
  // an entry leaves when its batch is accepted, refused, or fails SEND_RETRIES times.
  private outbox: RoboEventInput[] = [];
  private sendTimer?: ReturnType<typeof setTimeout>;
  private sendAfter = 0;
  private sendFailures = 0;
  private pumping?: Promise<void>;
  // Key: robot message id; the rating before the reader's first unconfirmed change, restored if sending finally fails.
  // Bounded by the messages held; updated on every confirmed rating.
  private readonly confirmed = new Map<string, RoboRating | undefined>();
  private unsaved = false;
  private readonly route: (path: string) => string;
  readonly card: RoboCardModel;

  constructor(private url: string, private request: typeof fetch = (input, init) => fetch(input, init),
    private readonly writeComment?: SaveRoboComment,
    private readonly visibility?: { minimized: boolean; save: (minimized: boolean) => Promise<void> }) {
    super();
    this.folded = visibility?.minimized ?? false;
    const [path, query = ''] = url.split('?');
    this.route = to => `${path.slice(0, path.length - ROBO_MESSAGES.length)}${to}?${query}`;
    this.card = new RoboCardModel(this.route, (input, init) => this.request(input, init), () => this.refresh());
  }

  get current() { return this.messages[this.cursor]; }
  get selection() { return this.selected; }

  get language() { return this.input?.language ?? 'en'; }

  /** `byReader` is false when the bot pressed the choice: it uses up an attempt but is not a reaction of the reader. */
  answer(index: number, byReader = true) {
    const message = this.current;
    if (!message?.quiz || this.selected !== undefined || !Number.isInteger(index) || !message.quiz.choices[index]) return;
    this.selected = index;
    const attempt = Math.min((this.attempts.get(message.id) ?? 0) + 1, 1000);
    this.attempts.set(message.id, attempt);
    if (byReader) this.record(message.id, { type: 'answered', detail: { choice: index, attempt } });
    // The answer is on screen now, so leaving the quiz no longer means the reader skipped it.
    else if (this.watch?.id === message.id) this.watch.sent = true;
    this.restartDisplay();
  }

  get feedback() { return this.panel; }
  /** True after a rating, dismissal or undo could not be delivered. Cleared by the next one and by the next bubble. */
  get feedbackFailed() { return this.unsaved; }
  get canUndo() { return !!this.removed; }

  /** The reader's two buttons: pressing the active one clears the rating. */
  rate(value: RoboRating) { return this.setRating(this.current?.rating === value ? 0 : value); }

  /** Saves at once. Every call sends the whole reaction, and the server keeps the last one. */
  setRating(value: RoboRating | 0, reasons: readonly RoboReason[] = [], note?: string) {
    const message = this.current;
    const text = note?.trim();
    if (!message || reasons.some(reason => !reasonsFor(value).includes(reason)) ||
        (text && (!value || text.length > ROBO_NOTE_LIMIT))) return false;
    if (!this.confirmed.has(message.id)) this.confirmed.set(message.id, message.rating);
    if (value) message.rating = value;
    else delete message.rating;
    this.panel = value ? { value, reasons: [...new Set(reasons)], ...(text ? { note: text } : {}), thanked: !!text || reasons.length > 0 } : undefined;
    this.sendRating(message.id);
    return true;
  }

  toggleReason(reason: RoboReason) {
    const panel = this.panel;
    if (!panel || !this.current || !reasonsFor(panel.value).includes(reason)) return false;
    panel.reasons = panel.reasons.includes(reason) ? panel.reasons.filter(item => item !== reason) : [...panel.reasons, reason];
    panel.thanked = true;
    this.sendRating(this.current.id);
    return true;
  }

  sendNote(note: string) {
    const text = note.trim();
    if (!this.panel || !this.current || !text || text.length > ROBO_NOTE_LIMIT) return false;
    this.panel.note = text;
    this.panel.thanked = true;
    this.sendRating(this.current.id);
    return true;
  }

  /** The bubble stays while the reader is writing a note. */
  holdNote(held: boolean) {
    if (this.noteHeld === held) return;
    this.noteHeld = held;
    this.idle();
  }

  private sendRating(messageId: string) {
    const { value = 0, reasons = [], note } = this.panel ?? {};
    this.unsaved = false;
    this.record(messageId, { type: 'rated', detail: { value, reasons: [...reasons], ...(note ? { note } : {}) } });
    this.idle();
    this.restartDisplay();
  }

  private idle() {
    clearTimeout(this.panelTimer);
    if (this.panel && !this.noteHeld) this.panelTimer = setTimeout(() => this.closeFeedback(), PANEL_IDLE);
  }

  private closeFeedback() {
    clearTimeout(this.panelTimer);
    this.panel = undefined;
    this.noteHeld = false;
    this.restartDisplay();
  }

  /** Removes the shown bubble and shows its neighbour: the next one if there is one, else the one before. */
  dismiss() {
    const message = this.current;
    if (!message) return false;
    const index = this.cursor;
    this.watch = undefined;
    this.messages.splice(index, 1);
    this.shown--;
    this.removed = { message, index };
    clearTimeout(this.undoTimer);
    this.undoTimer = setTimeout(() => { this.removed = undefined; this.emit(); }, UNDO_WINDOW);
    this.unsaved = false;
    this.record(message.id, { type: 'dismissed', detail: {} });
    if (index < this.messages.length) this.show(index);
    else if (index > 0) this.show(index - 1);
    else {
      clearTimeout(this.timer);
      clearTimeout(this.panelTimer);
      this.cursor = -1;
      this.settleAt = 0;
      this.paused = false;
      this.selected = this.panel = undefined;
      this.emit();
      void this.generate();
    }
    return true;
  }

  undoDismiss() {
    const removed = this.removed;
    if (!removed) return false;
    clearTimeout(this.undoTimer);
    this.removed = undefined;
    const index = Math.min(removed.index, this.messages.length);
    this.messages.splice(index, 0, removed.message);
    this.shown++;
    this.unsaved = false;
    this.record(removed.message.id, { type: 'restored', detail: {} });
    this.show(index);
    return true;
  }

  /** Opens the reader card. Reactions still on their way are delivered first so the card counts them. */
  async openCard() {
    const waiting = this.outbox.length > 0;
    const opened = this.card.open();
    if (!waiting) return opened;
    await this.flush();
    return this.card.load();
  }

  tryAgain() {
    if (this.selected === undefined) return;
    this.selected = undefined;
    this.restartDisplay();
  }

  get canComment() { return !!this.writeComment; }
  get commenting() { return !!this.current && this.saving.has(this.current.id); }
  get commentFailed() { return !!this.current && this.failed.has(this.current.id); }

  /** Each successful call adds another comment. */
  async comment() {
    const message = this.current;
    if (!message || !this.writeComment || this.saving.has(message.id)) return;
    const commentId = this.commentIds.get(message.id) ?? createBrowserUuid();
    this.commentIds.set(message.id, commentId);
    this.saving.add(message.id);
    this.failed.delete(message.id);
    this.restartDisplay();
    try {
      await this.writeComment(message, commentId);
      this.commentIds.delete(message.id);
      // Mutate in place: `move` compares message identity while older history loads.
      message.commented = true;
    } catch {
      this.failed.add(message.id);
    } finally {
      this.saving.delete(message.id);
      this.emit();
    }
  }

  get previous() { return this.cursor > 0 || (this.cursor === 0 && this.more && !this.loadingOlder); }
  get next() { return this.cursor >= 0 && this.cursor < this.shown; }

  follow(page: number, language: string) {
    const changed = this.input && (page !== this.input.page || language !== this.input.language);
    this.input = { page, language };
    if (changed) {
      // Abort obsolete work now, but only send the last page of a rapid scroll.
      this.refresh(false, this.visible ? 750 : 0);
    }
    else void this.generate();
  }

  get minimized() { return this.folded; }
  private get visible() { return this.tabVisible && !this.folded; }

  setMinimized(minimized: boolean) {
    if (this.folded === minimized) return;
    this.folded = minimized;
    void this.visibility?.save(minimized).catch(error => console.warn('Could not save Robo visibility', error));
    if (minimized) this.generation?.abort();
    if (this.tabVisible) this.updateVisibility();
    this.emit();
  }

  leaveViewer() {
    this.setVisible(false);
    this.generation?.abort();
    this.card.close();
  }

  setVisible(visible: boolean) {
    if (visible === this.tabVisible) return;
    this.tabVisible = visible;
    if (!visible) {
      // Abort page preparation and pending admission, never an acknowledged model stream.
      if (!this.running) this.generation?.abort();
      this.settleAt = 0;
      clearTimeout(this.wake);
    } else if (this.current && this.current.page === this.input?.page) {
      this.settleAt = performance.now() + DISPLAY;
    }
    if (!this.folded) this.updateVisibility();
  }

  private updateVisibility() {
    if (!this.visible) {
      clearTimeout(this.timer);
      clearTimeout(this.wake);
      if (this.current) this.remaining = this.tabVisible
        ? Math.max(0, this.remaining - (performance.now() - this.since)) : DISPLAY;
      this.gaze(false);
      this.beacon();
      return;
    }
    this.since = performance.now();
    this.gaze(true);
    this.schedule();
    void this.generate();
  }

  private schedule() {
    clearTimeout(this.timer);
    if (!this.visible || !this.current || this.panel || this.cursor + 1 >= this.messages.length) return;
    const wait = this.remaining - (performance.now() - this.since);
    this.timer = setTimeout(() => {
      if (!this.visible) return;
      if (performance.now() - this.since < this.remaining) { this.schedule(); return; }
      this.show(this.cursor + 1);
    }, Math.max(0, wait));
  }

  private show(index: number) {
    this.gaze(false);
    this.hasShownMessage = true;
    this.cursor = index;
    // A newly delivered bubble gets its reading time before another request starts.
    if (index > this.shown) this.settleAt = performance.now() + DISPLAY;
    this.shown = Math.max(this.shown, index);
    this.selected = this.panel = undefined;
    this.noteHeld = this.unsaved = false;
    clearTimeout(this.panelTimer);
    this.watch = { id: this.messages[index].id, ms: 0, since: this.visible ? performance.now() : undefined, sent: false };
    this.restartDisplay();
    void this.generate();
  }

  /** Stops (`open` false) or resumes the clock of the shown bubble. A display is reported once, when it first stops after SEEN_MIN. */
  private gaze(open: boolean) {
    const watch = this.watch;
    if (!watch) return;
    const now = performance.now();
    if (watch.since !== undefined) watch.ms += now - watch.since;
    watch.since = open ? now : undefined;
    if (open || watch.sent || watch.ms < SEEN_MIN) return;
    watch.sent = true;
    this.record(watch.id, { type: 'seen', detail: { ms: Math.min(Math.round(watch.ms), 86_400_000) } });
  }

  private record(messageId: string, event: RoboEvent) {
    if (this.outbox.length >= OUTBOX_LIMIT) {
      const seen = this.outbox.findIndex(item => item.type === 'seen');
      this.outbox.splice(Math.max(seen, 0), 1);
    }
    this.outbox.push({ key: createBrowserUuid(), messageId, ...event } as RoboEventInput);
    this.queue();
  }

  private queue() {
    clearTimeout(this.sendTimer);
    this.sendTimer = setTimeout(() => void this.pump(), Math.max(SEND_DELAY, this.sendAfter - performance.now()));
  }

  private pump() {
    return this.pumping ??= this.deliver().finally(() => { this.pumping = undefined; });
  }

  /** Sends what is waiting now. Resolves true when nothing is left unsent. */
  async flush() {
    this.sendAfter = 0;
    if (this.outbox.length) await this.pump();
    return !this.outbox.length;
  }

  private async deliver() {
    clearTimeout(this.sendTimer);
    while (this.outbox.length) {
      const batch = this.outbox.slice(0, ROBO_EVENT_BATCH);
      const result = await this.post(batch, false);
      if (result === 'retry' && this.sendFailures < SEND_RETRIES.length) {
        const wait = SEND_RETRIES[this.sendFailures++];
        this.sendAfter = performance.now() + wait;
        clearTimeout(this.sendTimer);
        this.sendTimer = setTimeout(() => void this.pump(), wait);
        return;
      }
      this.sendFailures = 0;
      this.settle(batch, result === 'ok');
    }
  }

  private async post(events: RoboEventInput[], keepalive: boolean) {
    try {
      const response = await this.request(this.route(ROBO_EVENTS), {
        method: 'POST', keepalive, headers: { 'Content-Type': 'application/json',
          ...(!this.visible && { 'X-PDFit-Robo-Inactive': '1' }) },
        body: JSON.stringify({ language: this.language, events } satisfies RoboEventsRequest), signal: AbortSignal.timeout(15_000),
      });
      return response.ok ? 'ok' : response.status >= 500 || response.status === 408 || response.status === 429 ? 'retry' : 'refused';
    } catch { return 'retry'; }
  }

  private settle(batch: RoboEventInput[], saved: boolean) {
    const sent = new Set(batch);
    const before = this.outbox.length;
    this.outbox = this.outbox.filter(event => !sent.has(event));
    let changed = false;
    for (const event of batch) {
      if (event.type === 'seen' || event.type === 'revisited' || event.type === 'answered') continue;
      if (saved) {
        if (event.type === 'rated') this.confirmed.set(event.messageId, event.detail.value || undefined);
        continue;
      }
      // Already gone: a keepalive copy of this batch was accepted first.
      if (before === this.outbox.length) continue;
      changed = this.unsaved = true;
      if (event.type !== 'rated' || this.outbox.some(item => item.type === 'rated' && item.messageId === event.messageId)) continue;
      const message = this.messages.find(item => item.id === event.messageId);
      const rating = this.confirmed.get(event.messageId);
      if (!message) continue;
      if (rating) message.rating = rating;
      else delete message.rating;
      if (message === this.current && this.panel) this.closeFeedback();
    }
    if (changed) this.emit();
  }

  /** The page may be going away: hand everything unsent to the browser. Keys make a repeated delivery harmless. */
  private beacon() {
    if (!this.outbox.length) return;
    clearTimeout(this.sendTimer);
    const batches: Promise<void>[] = [];
    for (let at = 0; at < this.outbox.length; at += ROBO_EVENT_BATCH) {
      const batch = this.outbox.slice(at, at + ROBO_EVENT_BATCH);
      batches.push(this.post(batch, true).then(result => { if (result === 'ok') this.settle(batch, true); }));
    }
    // What the browser did not deliver goes back to the ordinary path.
    void Promise.all(batches).then(() => { if (this.outbox.length) this.queue(); });
  }

  private restartDisplay() {
    this.remaining = DISPLAY;
    this.since = performance.now();
    this.schedule();
    this.emit();
  }

  async move(direction: -1 | 1) {
    if (direction === 1 ? !this.next : !this.previous) return;
    if (direction === -1 && this.cursor === 0) {
      this.loadingOlder = true;
      this.emit();
      const start = this.current;
      try {
        const history = await this.history(start.id);
        this.more = history.more;
        this.messages.unshift(...history.messages);
        if (this.removed) this.removed.index += history.messages.length;
        this.shown += history.messages.length;
        this.cursor += history.messages.length;
        if (this.current !== start || !history.messages.length) return;
      } catch { return; }
      finally { this.loadingOlder = false; this.emit(); }
    }
    this.show(this.cursor + direction);
    if (direction === -1) this.record(this.current.id, { type: 'revisited', detail: {} });
  }

  private async history(before?: string, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(15_000);
    const response = await this.request(this.url + (before ? '&before=' + before : ''), {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const data = response.ok && parseRoboHistory(await response.json());
    if (!data) throw new Error('Missing reading history');
    return data;
  }

  private async generate() {
    // One unseen bubble is enough: a longer queue would be written before the reader's latest reactions count.
    if (this.generation || !this.visible || !this.input || this.paused ||
        (this.loaded && this.messages.length - 1 > this.shown)) return;
    clearTimeout(this.wake);
    const wait = this.settleAt - performance.now();
    if (wait > 0) {
      this.wake = setTimeout(() => void this.generate(), wait);
      return;
    }
    const controller = new AbortController();
    const silence = new AbortController();
    const signal = AbortSignal.any([controller.signal, silence.signal]);
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const activity = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => silence.abort(), GENERATION_SILENCE);
    };
    this.generation = controller;
    this.emit();
    try {
      if (!this.loaded) {
        const history = await this.history(undefined, signal);
        if (signal.aborted) return;
        this.loaded = true;
        this.messages = history.messages;
        this.more = history.more;
        this.shown = this.messages.length - 1;
        if (this.shown >= 0) this.show(this.shown);
        else this.emit();
        if (!this.visible || signal.aborted) return;
      }
      const input: RoboInput = { ...this.input,
        ...(this.depth !== 2 && { depth: this.depth }), ...(this.length !== 2 && { length: this.length }) };
      const manual = this.manual;
      this.manual = false;
      activity();
      const response = await this.request(this.url, {
        signal, method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream',
          'X-PDFit-Robo-Progress': '1', ...(manual && { 'X-PDFit-Robo-Retry': 'manual' }) }, body: JSON.stringify(input),
      });
      let result: unknown;
      if (response.ok && response.body && response.headers.get('content-type')?.startsWith('text/event-stream')) {
        // The optional running frame is followed by exactly one result.
        for await (const data of readServerSentData(response.body, signal, activity)) {
          const frame = JSON.parse(data);
          if (frame?.running === true) { this.running = true; continue; }
          result = frame;
          break;
        }
      } else if (response.ok) result = await response.json();
      signal.throwIfAborted();
      if (isRoboRedraft(result)) {
        this.paused = true;
        return;
      }
      const message = parseRoboMessage(result);
      if (!message) throw new Error('No idea available');
      if (message.lesson && message.page !== this.input.page) { this.paused = true; return; }
      this.messages.push(message);
      // Replace a previous page only when the reader is still on the latest bubble.
      if (!this.current || (this.cursor === this.shown && !this.loadingOlder && !this.panel && !this.current.quiz &&
          message.page === this.input.page && this.current.page !== message.page))
        this.show(this.messages.length - 1);
      else if (this.cursor === this.messages.length - 2) this.schedule();
    } catch {
      if (!controller.signal.aborted) this.paused = true;
    } finally {
      clearTimeout(watchdog);
      this.running = false;
      this.generation = undefined;
      this.emit();
      void this.generate();
    }
  }
}

// Key: folder, filename and Drive file id. One entry per book opened in this tab, never cleared:
// the companion keeps its history and pending request while the reader is reopened.
const companions = new Map<string, RoboModel>();
export function getRobo(book: CommentBook, minimized: boolean) {
  const key = JSON.stringify([book.folder, book.filename, book.driveFileId]);
  let model = companions.get(key);
  if (!model) {
    const query = new URLSearchParams({ folder: book.folder, filename: book.filename });
    if (book.driveFileId) query.set('driveFileId', book.driveFileId);
    model = new RoboModel(`${BOOK_BOT_PATH}${ROBO_MESSAGES}?${query}`, undefined, roboCommentWriter(book), {
      minimized,
      save: value => viewerStateApi.saveRobo(book.folder, book.filename, value, book.driveFileId),
    });
    companions.set(key, model);
  }
  return model;
}

const text = (value: unknown, limit: number, name: string) => {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(`${name} must be text of 1 to ${limit} characters.`);
  return value;
};

/** The bot presses the same controls as the reader: read the bubble, turn it, answer, rate, dismiss, save or fold it, and keep the reader card. */
export async function runAssistantRoboAction(model: RoboModel, args: Record<string, unknown>) {
  const { operation } = args;
  const shown = () => {
    if (!model.current) throw new Error('The companion is not showing a message.');
    return model.current;
  };
  const guideId = () => {
    if (!isRoboId(args.guideId)) throw new Error('Give guideId, the id of a line returned by the card operation.');
    return args.guideId;
  };
  const card = model.card;
  let delivered: boolean | undefined;
  if (operation === 'previous') await model.move(-1);
  else if (operation === 'next') await model.move(1);
  else if (operation === 'answer') {
    if (typeof args.choice !== 'number' || !model.current?.quiz?.choices[args.choice]) throw new Error('Give the 0-based choice of the shown quiz.');
    model.answer(args.choice, false);
  } else if (operation === 'retry') model.tryAgain();
  else if (operation === 'comment') {
    shown();
    await model.comment();
    if (model.commentFailed) throw new Error('The message was not saved as a comment.');
  } else if (operation === 'minimize') model.setMinimized(true);
  else if (operation === 'restore') model.setMinimized(false);
  else if (operation === 'like' || operation === 'dislike' || operation === 'clear_rating') {
    shown();
    const value = operation === 'like' ? 1 : operation === 'dislike' ? -1 : 0;
    const allowed: readonly string[] = reasonsFor(value);
    const reasons = args.reasons ?? [];
    if (!Array.isArray(reasons) || reasons.some(reason => !allowed.includes(reason))) {
      throw new Error(value ? `reasons for ${operation} must be among: ${allowed.join(', ')}.` : 'clear_rating takes no reasons.');
    }
    if (args.note !== undefined && !value) throw new Error('clear_rating takes no note.');
    const note = args.note === undefined ? undefined : text(args.note, ROBO_NOTE_LIMIT, 'note');
    model.setRating(value, reasons as RoboReason[], note);
    delivered = await model.flush();
  } else if (operation === 'dismiss') {
    shown();
    model.dismiss();
    delivered = await model.flush();
  } else if (operation === 'undo_dismiss') {
    if (!model.undoDismiss()) throw new Error('There is no dismissed message to bring back. Undo is offered for a few seconds only.');
    delivered = await model.flush();
  } else if (operation === 'card') {
    if (!await model.openCard()) throw new Error('The reader card could not be loaded.');
  } else if (operation === 'card_close') card.close();
  else if (operation === 'card_add' || operation === 'card_edit') {
    const id = operation === 'card_edit' ? guideId() : undefined;
    if (id && !card.card && !await card.load()) throw new Error('The reader card could not be loaded.');
    const old = id ? card.card?.guides.find(guide => guide.id === id) : undefined;
    if (id && !old) throw new Error('No line has that guideId. Read the card first.');
    if (args.text === undefined && !old) throw new Error('Give text, the instruction for the robot.');
    if (old && args.scope !== undefined && args.scope !== old.scope) throw new Error('The scope of a line cannot change. Remove it and add it again with the other scope.');
    const input = parseRoboGuideInput({ do: args.text === undefined ? old?.do : text(args.text, ROBO_GUIDE_LIMIT, 'text'),
      when: args.when ?? old?.when ?? 'all', scope: args.scope ?? old?.scope ?? 'book' } satisfies Record<keyof RoboGuideInput, unknown>);
    if (!input) throw new Error(`when must be one of ${ROBO_GUIDE_TARGETS.join(', ')} and scope book or reader.`);
    if (!await (id ? card.edit(id, input) : card.add(input))) {
      throw new Error(card.error === 'full' ? 'That scope has no room for another line. Remove one first.' : 'The line was not saved.');
    }
  } else if (operation === 'card_remove') {
    if (!await card.remove(guideId())) throw new Error('The line was not removed.');
  } else if (operation === 'reflect') {
    await model.flush();
    if (!await card.load() || !card.card) throw new Error('The reader card could not be loaded.');
    if (card.reflecting) throw new Error('A reflection is already running.');
    if (!card.card.pending) throw new Error('No reactions are waiting to be reflected.');
    if (!await card.reflect(model.language)) throw new Error('The reflection failed. Try again later.');
  } else if (operation !== 'state') throw new Error('Unknown companion operation.');
  const message = model.current;
  const feedback = model.feedback;
  const kept = typeof operation === 'string' && /^(card|reflect)/.test(operation) ? card.card : undefined;
  return { minimized: model.minimized,
    message: message && { page: message.page, text: message.text, ...(message.lesson && { lesson: message.lesson }), quiz: message.quiz, saved: !!message.commented, rating: message.rating ?? 0,
      ...(feedback && { reasons: feedback.reasons, note: feedback.note ?? null }) },
    selected: model.selection ?? null, hasPrevious: model.previous, hasNext: model.next, canUndoDismiss: model.canUndo,
    // False: the reaction is kept in this tab and is still being sent.
    ...(delivered !== undefined && { delivered }),
    ...(kept && { card: { open: card.opened, guides: kept.guides, quiz: kept.quiz, pending: kept.pending,
      reflecting: card.reflecting, reflectedAt: kept.reflectedAt } }) };
}
