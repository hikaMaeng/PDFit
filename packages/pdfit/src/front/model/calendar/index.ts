import { CALENDAR, calendarRoutes as routes, isPlan, pageNumber, parseBooks, parseCalendar, validDate,
  type CalendarMonth, type PlanInput, type ReadingBook, type ReadingPlan, type VisitBoundary } from '../../../common/protocol/calendar/index.js';
import { assignmentDate } from '../../../common/protocol/calendar/schedule.js';
import { Emitter } from './Emitter.js';
import { localDate } from './clock.js';

async function request(route: { method: string; path: string }, body?: unknown, suffix = '', signal?: AbortSignal) {
  const response = await fetch(CALENDAR + route.path + suffix, {
    method: route.method, cache: 'no-store', signal,
    ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.status === 204 ? undefined : await response.json() as unknown;
}

class CalendarModel extends Emitter {
  selected = localDate();
  today = this.selected;
  data?: CalendarMonth;
  failed = false;
  private pending?: AbortController;

  get first() { return this.selected.slice(0, 8) + '01'; }

  select(date: string) {
    if (!validDate(date)) return;
    const change = this.first !== date.slice(0, 8) + '01';
    this.selected = date;
    if (change) { this.data = undefined; void this.refresh(); }
    this.emit();
  }

  shift(delta: number) {
    const date = new Date(this.first);
    date.setUTCMonth(date.getUTCMonth() + delta);
    this.select(date.toISOString().slice(0, 10));
  }

  refresh = async () => {
    this.today = localDate();
    this.pending?.abort();
    const { signal } = this.pending = new AbortController();
    try {
      const query = new URLSearchParams({ first: this.first, zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      const data = parseCalendar(await request(routes.month, undefined, '?' + query, signal));
      if (signal.aborted) return;
      this.data = data;
      this.failed = false;
    } catch {
      if (signal.aborted) return;
      this.failed = true;
    }
    this.emit();
  };
}

export const calendar = new CalendarModel();

class VisitEditor extends Emitter {
  saving = false;
  failed?: string;

  async merge(date: string, boundary: VisitBoundary, undo = false) {
    if (this.saving) return;
    this.saving = true;
    this.failed = undefined;
    this.emit();
    try {
      await request(routes.merge, { date, boundary, undo });
    } catch {
      this.failed = boundary.current;
    } finally {
      await calendar.refresh();
      this.saving = false;
      this.emit();
    }
  }
}

export const visitEditor = new VisitEditor();

class PlanEditor extends Emitter {
  open = false;
  id?: string;
  book: ReadingBook | null = null;
  start = '';
  weekdays: number[] = [];
  daily = '';
  total = 0;
  options: ReadingBook[] = [];
  searching = false;
  counting = false;
  saving = false;
  failed = false;
  private searchTask?: AbortController;
  private countTask?: AbortController;

  begin(plan?: ReadingPlan) {
    this.open = true;
    this.id = plan?.id;
    this.start = plan?.start ?? calendar.selected;
    this.weekdays = plan?.weekdays ?? [0, 1, 2, 3, 4, 5, 6];
    this.daily = String(plan?.daily ?? 10);
    this.options = [];
    this.choose(plan?.book ?? null);
    void this.search('');
  }

  close = () => {
    if (this.saving) return;
    this.searchTask?.abort();
    this.countTask?.abort();
    this.open = false;
    this.emit();
  };

  async search(query: string) {
    this.searchTask?.abort();
    const { signal } = this.searchTask = new AbortController();
    this.searching = true;
    this.emit();
    try {
      const books = parseBooks(await request(routes.books, undefined, '?q=' + encodeURIComponent(query), signal));
      if (!signal.aborted) this.options = books;
    } catch { if (!signal.aborted) this.failed = true; }
    finally { if (!signal.aborted) { this.searching = false; this.emit(); } }
  }

  async choose(book: ReadingBook | null) {
    this.countTask?.abort();
    this.book = book;
    this.failed = false;
    this.total = 0;
    this.counting = !!book;
    this.emit();
    if (!book) return;
    const { signal } = this.countTask = new AbortController();
    try {
      const total = await request(routes.count, book, '', signal);
      if (!pageNumber(total)) throw new Error('Invalid count');
      if (!signal.aborted) this.total = total;
    } catch { if (!signal.aborted) this.failed = true; }
    finally { if (!signal.aborted) { this.counting = false; this.emit(); } }
  }

  set(fields: Partial<Pick<PlanEditor, 'start' | 'daily' | 'weekdays'>>) {
    Object.assign(this, fields);
    this.emit();
  }

  get draft() {
    const { book, start, weekdays, total, id } = this;
    if (!book) return;
    const plan = { book, start, weekdays, daily: Number(this.daily), total, id } satisfies PlanInput & { id?: string };
    if (!isPlan(plan)) return;
    const days = Math.ceil(total / plan.daily);
    const first = assignmentDate(plan, 0);
    const last = assignmentDate(plan, days - 1);
    if (first && last) return { plan, first, last, days };
  }

  async submit(remove = false) {
    const draft = this.draft;
    if (this.saving || (remove ? !this.id : !draft)) return;
    this.saving = true;
    this.failed = false;
    this.emit();
    try {
      if (remove && this.id) await request({ ...routes.remove, path: routes.remove.path.replace(':id', this.id) });
      else if (draft) await request(routes.save, draft.plan);
      this.saving = false;
      this.close();
      const first = calendar.first;
      if (!remove && draft) calendar.select(draft.first);
      if (calendar.first === first) await calendar.refresh();
    } catch {
      this.saving = false;
      this.failed = true;
      this.emit();
    }
  }
}

export const editor = new PlanEditor();
