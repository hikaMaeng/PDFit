export const CALENDAR = '/api/calendar';
export const CALENDAR_PAGE = '/calendar';
export const calendarRoutes = {
  month: { method: 'get', path: '/month' },
  books: { method: 'get', path: '/books' },
  count: { method: 'post', path: '/count' },
  report: { method: 'post', path: '/report' },
  merge: { method: 'post', path: '/visits/merge' },
  save: { method: 'post', path: '/plans' },
  remove: { method: 'delete', path: '/plans/:id' },
} as const;

export type ReadingBook = { folder: string; filename: string; source: string; mountId?: string };
export type VisitBoundary = { previous: string; current: string };
export type ReadingVisit = { opened: string | null; elapsed: number; merge?: VisitBoundary; undo?: VisitBoundary };
export type ReadingSession = { date: string; book: ReadingBook; pages: number[]; elapsed: number; opened?: string | null };
export type ReadingDay = Omit<ReadingSession, 'opened'> & { visits: ReadingVisit[]; clips: number };
export type ReadingReport = ReadingSession & { session: string; total: number; span?: number };
export type PlanInput = { book: ReadingBook; start: string; weekdays: number[]; daily: number; total: number };
export type ReadingPlan = PlanInput & { id: string };
export type CalendarMonth = { history: ReadingDay[]; plans: ReadingPlan[] };

export function validDate(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
export function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
}
export function pageNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 1_000_000;
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function isBook(value: unknown): value is ReadingBook {
  return object(value) && typeof value.folder === 'string' && value.folder.length <= 1024
    && typeof value.filename === 'string' && !!value.filename && value.filename.length <= 1024
    && (value.mountId === undefined || validId(value.mountId))
    && typeof value.source === 'string' && value.source.length <= 1024
    && !/[\0]/.test(value.folder + value.filename + value.source);
}
export function isPlan(value: unknown): value is PlanInput {
  return object(value) && isBook(value.book) && validDate(value.start)
    && pageNumber(value.daily) && pageNumber(value.total) && Array.isArray(value.weekdays)
    && value.weekdays.length > 0 && value.weekdays.length <= 7
    && new Set(value.weekdays).size === value.weekdays.length
    && value.weekdays.every(n => Number.isInteger(n) && n >= 0 && n < 7);
}
function validOpening(value: unknown) {
  return value === null || (typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value));
}
function isSession(value: unknown): value is ReadingSession {
  return object(value) && validDate(value.date) && isBook(value.book)
    && Array.isArray(value.pages) && value.pages.length > 0 && value.pages.every(pageNumber)
    && typeof value.elapsed === 'number' && Number.isSafeInteger(value.elapsed) && value.elapsed >= 0;
}
export function isReport(value: unknown): value is ReadingReport {
  if (!object(value) || !validId(value.session) || !pageNumber(value.total)) return false;
  const { total, span } = value;
  return isSession(value) && (value.opened === undefined || validOpening(value.opened)
    || (typeof value.opened === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}$/.test(value.opened)))
    && value.elapsed <= 26 * 3600000 && value.pages.every(p => p <= total)
    && (span === undefined || (typeof span === 'number' && Number.isInteger(span)
      && span >= value.elapsed && span <= 26 * 3600000));
}
export function isBoundary(value: unknown): value is VisitBoundary {
  return object(value) && validId(value.previous) && validId(value.current) && value.previous !== value.current;
}
function isDay(value: unknown): value is ReadingDay {
  return object(value) && typeof value.clips === 'number' && Number.isSafeInteger(value.clips) && value.clips >= 0
    && Array.isArray(value.visits) && value.visits.every(visit => object(visit) && validOpening(visit.opened)
      && (visit.merge === undefined || isBoundary(visit.merge)) && (visit.undo === undefined || isBoundary(visit.undo))
      && typeof visit.elapsed === 'number' && Number.isSafeInteger(visit.elapsed) && visit.elapsed >= 0)
    && isSession(value);
}
export function parseCalendar(value: unknown): CalendarMonth {
  if (!object(value) || !Array.isArray(value.history) || !value.history.every(isDay)
    || !Array.isArray(value.plans) || !value.plans.every(p => validId(p?.id) && isPlan(p))) {
    throw new Error('Invalid calendar');
  }
  return { history: value.history, plans: value.plans };
}
export function parseBooks(value: unknown): ReadingBook[] {
  if (!Array.isArray(value) || !value.every(isBook)) throw new Error('Invalid books');
  return value;
}
export function bookKey(book: ReadingBook) {
  return book.source || JSON.stringify([book.folder, book.filename]);
}
