import type { LibrarianActivity, LibrarianImage, LibrarianSession, LibrarianSessionSummary, LibrarianTurn } from '../../common/protocol/librarian/index.js';
import { SliceModel } from './SliceModel.js';

// Responses are JSON. Compare fields directly, including nested artifacts and
// failure details, without serializing the previous transcript on every delta.
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => same(item, b[i]));
  if (Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key)
    && same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

function update<T>(slice: SliceModel<T>, next: T) {
  if (!same(slice.value, next)) slice.set(next);
}

export type ReplyModel = SliceModel<Omit<LibrarianTurn, 'activity'>>;

// Only the selected conversation is retained. Its rows stay alive when the
// popup closes, and become collectible together when the user switches sessions.
export class TranscriptModel {
  readonly rows = new SliceModel<readonly ReplyModel[]>([]);
  constructor(readonly id: string) {}

  accept(turns: LibrarianTurn[]) {
    const current = this.rows.value;
    const unchangedOrder = turns.length === current.length && turns.every((turn, i) => turn.id === current[i].value.id);
    const previous = unchangedOrder ? undefined : new Map(current.map(row => [row.value.id, row]));
    const next: ReplyModel[] = [];
    for (const [index, turn] of turns.entries()) {
      const row = previous ? previous.get(turn.id) : current[index];
      // Activity belongs only to the progress line. It must never invalidate Markdown.
      const { activity: _activity, ...body } = turn;
      if (row) update(row, body);
      if (!unchangedOrder) next.push(row ?? new SliceModel(body));
    }
    if (!unchangedOrder) this.rows.set(next);
  }
}

type Selection = { transcript: TranscriptModel; id: string; title: string; runningId?: string; rewrite?: string };

export class Conversation {
  readonly history = new SliceModel<readonly LibrarianSessionSummary[]>([]);
  readonly selection = new SliceModel<Selection | null>(null);
  readonly activity = new SliceModel<(LibrarianActivity & { localStart: number }) | undefined>(undefined);
  readonly working = new SliceModel<string | undefined>(undefined);
  readonly question = new SliceModel('');
  readonly images = new SliceModel<LibrarianImage[]>([]);
  readonly pdfs = new SliceModel<File[]>([]);
  readonly readingFiles = new SliceModel(false);
  private fileQueue = Promise.resolve();

  // Keep paste order even if a later file is smaller and finishes first.
  enqueueFiles(read: () => Promise<void>, setError: (message: string) => void) {
    this.readingFiles.set(true);
    const queued = this.fileQueue.then(read).catch(reason => {
      setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => {
      if (this.fileQueue === queued) this.readingFiles.set(false);
    });
    this.fileQueue = queued;
  }

  acceptHistory(items: LibrarianSessionSummary[]) {
    update(this.history, items);
  }

  accept(session: LibrarianSession | null) {
    if (!session) {
      this.activity.set(undefined);
      this.selection.set(null);
      return;
    }
    const current = this.selection.value;
    const transcript = current?.id === session.id ? current.transcript : new TranscriptModel(session.id);
    transcript.accept(session.turns);
    const running = session.turns.find(turn => turn.status === 'running');
    const last = session.turns.at(-1);
    const activity = running?.activity;
    const previous = this.activity.value;
    if (activity) {
      // Server and browser wall clocks may differ. Keep one monotonic origin across deltas.
      const { elapsedMs, ...details } = activity;
      const continuing = previous && current?.id === session.id && current.runningId === running?.id
        && previous.phase === activity.phase && previous.startedAt === activity.startedAt;
      const localStart = continuing ? previous.localStart : performance.now() - (elapsedMs ?? 0);
      update(this.activity, { ...details, localStart });
    } else this.activity.set(undefined);
    update(this.selection, {
      id: session.id, title: session.title, transcript, runningId: running?.id,
      rewrite: last?.status === 'incomplete' ? last.question : undefined,
    });
  }
}

// The original tab host scopes the draft and current conversation. Replacing
// host callbacks while navigating must not reset the current execution.
const conversations = new WeakMap<object, Conversation>();
export function conversationFor(owner: object) {
  let model = conversations.get(owner);
  if (!model) {
    model = new Conversation();
    conversations.set(owner, model);
  }
  return model;
}
