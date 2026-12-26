import type { ReadingBook, ReadingReport } from '../../../common/protocol/calendar/index.js';

export function localDate(time = Date.now()) {
  const date = new Date(time);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

// Reports are cumulative within one continuous reading interval and local day.
export class ReadingClock {
  private session = '';
  private last = 0;
  private active: number[] = [];
  private date = '';
  private opened = '';
  private started = 0;
  private span = 0;
  private pausedAt?: number;
  private focusOnly = false;
  private elapsed = 0;
  private pages = new Set<number>();
  private total = 0;
  private dirty = false;

  constructor(readonly book: ReadingBook, private readonly newSession: () => string,
    private readonly send: (report: ReadingReport) => void) {}

  sample(now: number, total: number, visible: number[], focused: boolean, spoken?: number, reopened = false) {
    // Ignore long gaps left by a sleeping device. Background audio timers can be throttled.
    let cursor = Math.max(this.last, now - 90000);
    while (this.active.length && cursor < now) {
      const midnight = new Date(cursor);
      midnight.setHours(24, 0, 0, 0);
      const end = Math.min(now, midnight.getTime());
      this.record(cursor, this.active, end - cursor);
      cursor = end;
    }
    const next = focused ? [...visible] : [];
    if (spoken) next.push(spoken);
    // Reusing a named window can fire focus/blur/focus around a single open command.
    // Keep that burst in one visit, but never add the unfocused gap to elapsed time.
    if (reopened || next.length) {
      const resumed = this.pausedAt !== undefined && now - this.pausedAt > 1000;
      if (resumed || (reopened && !spoken && now - this.started > 1000)) {
        this.flush();
        this.dirty = false;
        this.session = '';
        this.focusOnly = resumed;
      }
      if (reopened || spoken) this.focusOnly = false;
      this.pausedAt = undefined;
    } else if (!focused && this.session) {
      this.pausedAt ??= now;
    }
    const stopped = this.active.length > 0 && next.length === 0;
    this.active = next;
    this.last = now;
    if (total) this.total = total;
    if (next.length) this.record(now, next, 0);
    else if (reopened && visible.length) this.record(now, visible, 0);
    if (stopped) this.flush();
  }

  private record(time: number, pages: number[], elapsed: number) {
    const date = localDate(time);
    if (!this.session || date !== this.date) {
      this.flush();
      this.session = this.newSession();
      this.date = date;
      this.started = time;
      const start = new Date(time);
      this.opened = [start.getHours(), start.getMinutes(), start.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
        + '.' + String(start.getMilliseconds()).padStart(3, '0');
      this.elapsed = 0;
      this.pages.clear();
    }
    // The last active instant includes short pauses, unlike the credited reading time.
    this.span = time + elapsed - this.started;
    this.elapsed += elapsed;
    for (const page of pages) this.pages.add(page);
    this.dirty = true;
  }

  flush() {
    // Closing a background window can give it focus briefly. Keep real opens and narration immediately.
    if (!this.dirty || !this.total || (this.focusOnly && this.elapsed < 1000)) return;
    this.focusOnly = false;
    this.dirty = false;
    this.send({ book: this.book, session: this.session, date: this.date,
      opened: this.opened, total: this.total, elapsed: this.elapsed, span: this.span, pages: [...this.pages] });
  }
}
