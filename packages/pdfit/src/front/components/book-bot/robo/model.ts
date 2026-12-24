import { Emitter } from '../../../model/page-translation/Emitter.js';
import { readServerSentData } from '../../../../common/protocol/server-sent-data.js';
import {
  ROBO_MESSAGES, isRoboRedraft, parseRoboHistory, parseRoboMessage, type RoboMessage, type RoboInput,
} from '../../../../common/protocol/book-bot/robo.js';
import { BOOK_BOT_PATH } from '../../../../common/protocol/book-bot/index.js';
import { bookCommentUrl, parseBookComment, type CommentBook } from '../../../../common/protocol/book-comments/index.js';
import { createBrowserUuid } from '../../../browserUuid.js';
import { localPageRevision, pageRevisionHeaders } from '../../../api/pageRevision.js';
import { publishBookCommentChange } from '../../book-comments/countModel.js';

const DISPLAY = 60_000;
const RETRY = 300_000;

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
  private tabVisible = false;
  private folded = false;
  private generation?: AbortController;
  private input?: RoboInput;
  private retryAt = 0;
  private remaining = DISPLAY;
  private since = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private retry?: ReturnType<typeof setTimeout>;
  // Key: robot message id; the value is the comment id to reuse until that save succeeds.
  // Bounded by the messages held for this book and cleared on success.
  private readonly commentIds = new Map<string, string>();
  private readonly saving = new Set<string>();
  private readonly failed = new Set<string>();

  constructor(private url: string, private request = fetch, private readonly writeComment?: SaveRoboComment) { super(); }

  get current() { return this.messages[this.cursor]; }
  get selection() { return this.selected; }

  answer(index: number) {
    const quiz = this.current?.quiz;
    if (!quiz || this.selected !== undefined || !Number.isInteger(index) || !quiz.choices[index]) return;
    this.selected = index;
    this.restartDisplay();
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

  get previous() { return this.cursor > 0 || (this.more && !this.loadingOlder); }
  get next() { return this.cursor < this.shown; }

  follow(page: number, language: string) {
    this.input = { page, language };
    void this.generate();
  }

  get minimized() { return this.folded; }
  private get visible() { return this.tabVisible && !this.folded; }

  setMinimized(minimized: boolean) {
    if (this.folded === minimized) return;
    this.folded = minimized;
    if (minimized) this.generation?.abort();
    if (this.tabVisible) this.updateVisibility();
    this.emit();
  }

  setVisible(visible: boolean) {
    if (visible === this.tabVisible) return;
    this.tabVisible = visible;
    if (!this.folded) this.updateVisibility();
  }

  private updateVisibility() {
    if (!this.visible) {
      clearTimeout(this.timer);
      clearTimeout(this.retry);
      if (this.current) this.remaining = Math.max(0, this.remaining - (performance.now() - this.since));
      return;
    }
    this.since = performance.now();
    this.schedule();
    void this.generate();
  }

  private schedule() {
    clearTimeout(this.timer);
    if (!this.visible || this.cursor + 1 >= this.messages.length) return;
    const wait = this.remaining - (performance.now() - this.since);
    this.timer = setTimeout(() => {
      if (!this.visible) return;
      if (performance.now() - this.since < this.remaining) { this.schedule(); return; }
      this.show(this.cursor + 1);
    }, Math.max(0, wait));
  }

  private show(index: number) {
    this.cursor = index;
    this.shown = Math.max(this.shown, index);
    this.selected = undefined;
    this.restartDisplay();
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
        this.shown += history.messages.length;
        this.cursor += history.messages.length;
        if (this.current !== start || !history.messages.length) return;
      } catch { return; }
      finally { this.loadingOlder = false; this.emit(); }
    }
    this.show(this.cursor + direction);
  }

  private async history(before?: string) {
    const response = await this.request(this.url + (before ? '&before=' + before : ''), { signal: AbortSignal.timeout(15_000) });
    const data = response.ok && parseRoboHistory(await response.json());
    if (!data) throw new Error('Missing reading history');
    return data;
  }

  private async generate() {
    if (this.generation || !this.visible || !this.input) return;
    clearTimeout(this.retry);
    const wait = this.retryAt - performance.now();
    if (wait > 0) {
      this.retry = setTimeout(() => void this.generate(), wait);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    this.generation = controller;
    try {
      if (!this.loaded) {
        const history = await this.history();
        this.loaded = true;
        this.messages = history.messages;
        this.more = history.more;
        if (this.messages.length) this.show(this.messages.length - 1);
        if (!this.visible || signal.aborted) return;
      }
      // Snapshot only at dispatch. Turning a page never cancels an in-flight request.
      const response = await this.request(this.url, {
        signal, method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(this.input),
      });
      let result: unknown;
      if (response.ok && response.body && response.headers.get('content-type')?.startsWith('text/event-stream')) {
        for await (const data of readServerSentData(response.body, signal)) result = JSON.parse(data);
      } else if (response.ok) result = await response.json();
      if (signal.aborted) return;
      if (isRoboRedraft(result)) {
        this.retryAt = performance.now() + 15_000;
        return;
      }
      const message = parseRoboMessage(result);
      if (!message) throw new Error('No idea available');
      this.messages.push(message);
      if (!this.current) this.show(0);
      else if (this.cursor === this.messages.length - 2) this.schedule();
    } catch {
      if (!signal.aborted) this.retryAt = performance.now() + RETRY;
    } finally {
      this.generation = undefined;
      void this.generate();
    }
  }
}

// Key: folder, filename and Drive file id. One entry per book opened in this tab, never cleared:
// the companion keeps its history and pending request while the reader is reopened.
const companions = new Map<string, RoboModel>();
export function getRobo(book: CommentBook) {
  const key = JSON.stringify([book.folder, book.filename, book.driveFileId]);
  let model = companions.get(key);
  if (!model) {
    const query = new URLSearchParams({ folder: book.folder, filename: book.filename });
    if (book.driveFileId) query.set('driveFileId', book.driveFileId);
    model = new RoboModel(`${BOOK_BOT_PATH}${ROBO_MESSAGES}?${query}`, undefined, roboCommentWriter(book));
    companions.set(key, model);
  }
  return model;
}

/** The bot presses the same controls as the reader: read the bubble, turn it, answer, save or fold it. */
export async function runAssistantRoboAction(model: RoboModel, args: Record<string, unknown>) {
  if (args.operation === 'previous') await model.move(-1);
  else if (args.operation === 'next') await model.move(1);
  else if (args.operation === 'answer') {
    if (typeof args.choice !== 'number' || !model.current?.quiz?.choices[args.choice]) throw new Error('Give the 0-based choice of the shown quiz.');
    model.answer(args.choice);
  } else if (args.operation === 'retry') model.tryAgain();
  else if (args.operation === 'comment') {
    if (!model.current) throw new Error('The companion is not showing a message.');
    await model.comment();
    if (model.commentFailed) throw new Error('The message was not saved as a comment.');
  } else if (args.operation === 'minimize') model.setMinimized(true);
  else if (args.operation === 'restore') model.setMinimized(false);
  const message = model.current;
  return { minimized: model.minimized, message: message && { page: message.page, text: message.text, quiz: message.quiz, saved: !!message.commented },
    selected: model.selection ?? null, hasPrevious: model.previous, hasNext: model.next };
}
