import { scheduleVisiblePoll } from './visiblePoll.js';
import { sameSnapshot } from './sameSnapshot.js';
import { Emitter } from './page-translation/Emitter.js';
import {
  ROBO_CARD, ROBO_REFLECT, parseRoboCard, parseRoboGuideInput, type RoboCard, type RoboGuideInput,
} from '../../common/protocol/book-bot/roboFeedback.js';

/** `full`: the scope has no room for another line of the reader's own. */
export type RoboCardFailure = 'load' | 'save' | 'full' | 'reflect';
const POLL = 3_000;
const POLLS = 40;
const json = { 'Content-Type': 'application/json' };

/**
 * What the robot keeps about the reader of one book. Owned by that book's RoboModel and lives as long as it does.
 * `data` is the last card the server returned: replaced when its contents change, never edited here.
 */
export class RoboCardModel extends Emitter {
  private data?: RoboCard;
  private shown = false;
  private loads = 0;
  private turn = 0;
  private working = false;
  private asking = false;
  private failure?: RoboCardFailure;
  // Re-reads the card while the server reports a running reflection. Bounded by POLLS; cleared by close and by each load.
  private cancelPoll?: () => void;
  private polls = 0;

  constructor(private readonly route: (path: string) => string, private readonly request: typeof fetch,
    private readonly guidesChanged?: () => void) { super(); }

  private accept(card: RoboCard) {
    if (sameSnapshot(this.data, card)) return false;
    if (this.data && sameSnapshot(this.data.guides, card.guides)) card.guides = this.data.guides;
    const signature = (data: RoboCard) => JSON.stringify(data.guides.map(g => [g.id, g.by, g.scope, g.when, g.do]));
    const changed = this.data && signature(this.data) !== signature(card);
    this.data = card;
    if (changed) this.guidesChanged?.();
    return true;
  }

  get card() { return this.data; }
  get opened() { return this.shown; }
  get loading() { return this.loads > 0; }
  get saving() { return this.working; }
  get reflecting() { return this.asking || !!this.data?.reflecting; }
  get canReflect() { return !!this.data?.pending && !this.reflecting; }
  get error() { return this.failure; }

  open() {
    this.shown = true;
    this.polls = 0;
    this.failure = undefined;
    return this.load();
  }

  close() {
    if (!this.shown) return;
    this.shown = false;
    this.cancelPoll?.();
    this.emit();
  }

  load = () => this.read(false);

  private async read(background: boolean): Promise<boolean> {
    this.cancelPoll?.();
    const turn = ++this.turn;
    let changed = false;
    if (!background) { this.loads++; this.emit(); }
    try {
      const response = await this.request(this.route(ROBO_CARD), { signal: AbortSignal.timeout(15_000) });
      const card = response.ok ? parseRoboCard(await response.json()) : null;
      if (!card) throw new Error('Missing reader card');
      if (turn !== this.turn) return true;
      changed = this.accept(card);
      if (this.failure === 'load') { this.failure = undefined; changed = true; }
      if (card.reflecting && this.shown && this.polls < POLLS) {
        this.polls++;
        this.cancelPoll = scheduleVisiblePoll(() => void this.read(true), POLL);
      } else this.polls = 0;
      return true;
    } catch {
      if (turn === this.turn && this.failure !== 'load') { this.failure = 'load'; changed = true; }
      return false;
    } finally {
      if (!background) this.loads--;
      if (!background || changed) this.emit();
    }
  }

  add(input: RoboGuideInput) { return this.write('POST', ROBO_CARD, input); }
  /** The scope of a line stays as it was written. */
  edit(id: string, input: Pick<RoboGuideInput, 'do' | 'when'>) { return this.write('PATCH', `${ROBO_CARD}/${id}`, { ...input, scope: 'book' }); }
  remove(id: string) { return this.write('DELETE', `${ROBO_CARD}/${id}`); }

  private async write(method: string, path: string, input?: RoboGuideInput) {
    const guide = input && parseRoboGuideInput(input);
    if (this.working || guide === null) return false;
    this.working = true;
    this.failure = undefined;
    this.emit();
    let status = 0;
    let card: RoboCard | null = null;
    try {
      const response = await this.request(this.route(path), {
        method, ...(guide && { headers: json, body: JSON.stringify({ do: guide.do, when: guide.when, ...(method === 'POST' && { scope: guide.scope }) }) }),
        signal: AbortSignal.timeout(15_000),
      });
      status = response.status;
      if (response.ok) card = parseRoboCard(await response.json().catch(() => null));
    } catch { /* Reported below. */ }
    const saved = status >= 200 && status < 300;
    this.working = false;
    if (!saved) this.failure = status === 409 ? 'full' : 'save';
    else if (card) { this.turn++; this.accept(card); }
    this.emit();
    if (saved && !card) await this.load();
    return saved;
  }

  /** Asks the server to fold the waiting reactions into the card now, then reads the result. */
  async reflect(language: string) {
    if (!this.canReflect) return false;
    this.asking = true;
    this.failure = undefined;
    this.emit();
    let done = false;
    let card: RoboCard | null = null;
    try {
      // The server lets one reflection run for up to ten minutes.
      const response = await this.request(this.route(ROBO_REFLECT), {
        method: 'POST', headers: json, body: JSON.stringify({ language }), signal: AbortSignal.timeout(600_000),
      });
      done = response.ok;
      if (done) card = parseRoboCard(await response.json().catch(() => null));
    } catch { /* Reported below. */ }
    this.asking = false;
    if (card) { this.turn++; this.accept(card); }
    this.emit();
    if (!card) await this.load();
    if (!done) { this.failure = 'reflect'; this.emit(); }
    return done;
  }
}
