import type { ReadingBook, ReadingReport } from '../../../common/protocol/calendar/index.js';

export function localDate(time = Date.now()) {
  const date = new Date(time);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

// The snapshot is cumulative per viewer and local day, including repeated visits to a page.
export class ReadingClock {
  private last = 0;
  private active: number[] = [];
  private date = '';
  private opened = '';
  private elapsed = 0;
  private pages = new Set<number>();
  private total = 0;
  private dirty = false;

  constructor(readonly book: ReadingBook, private readonly session: string,
    private readonly send: (report: ReadingReport) => void) {}

  sample(now: number, total: number, visible: number[], focused: boolean, spoken?: number) {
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
    const stopped = this.active.length > 0 && next.length === 0;
    this.active = next;
    this.last = now;
    if (total) this.total = total;
    if (next.length) this.record(now, next, 0);
    if (stopped) this.flush();
  }

  private record(time: number, pages: number[], elapsed: number) {
    const date = localDate(time);
    if (date !== this.date) {
      this.flush();
      this.date = date;
      const start = new Date(time);
      this.opened = [start.getHours(), start.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
      this.elapsed = 0;
      this.pages.clear();
    }
    this.elapsed += elapsed;
    for (const page of pages) this.pages.add(page);
    this.dirty = true;
  }

  flush() {
    if (!this.dirty || !this.total) return;
    this.dirty = false;
    this.send({ book: this.book, session: this.session, date: this.date,
      opened: this.opened, total: this.total, elapsed: this.elapsed, pages: [...this.pages] });
  }
}
