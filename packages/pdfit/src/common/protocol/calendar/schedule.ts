import { bookKey, type PlanInput, type ReadingDay, type ReadingSession } from './index.js';

const dayMs = 86400000;
// Civil dates use UTC arithmetic so a DST change never adds or skips an assignment.
export function dateAfter(date: string, days: number) {
  return new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
}

export function assignmentDate(plan: PlanInput, index: number) {
  const weekday = new Date(plan.start).getUTCDay();
  const offsets = plan.weekdays.map(day => (day - weekday + 7) % 7).sort((a, b) => a - b);
  const days = Math.floor(index / offsets.length) * 7 + offsets[index % offsets.length];
  const time = Date.parse(plan.start) + days * dayMs;
  return time > Date.parse('9999-12-31') ? null : dateAfter(plan.start, days);
}

export function assignment(plan: PlanInput, date: string, history: ReadingDay[]) {
  if (date < plan.start || !plan.weekdays.includes(new Date(date).getUTCDay())) return;
  const days = (Date.parse(date) - Date.parse(plan.start)) / dayMs;
  const startDay = new Date(plan.start).getUTCDay();
  const index = Math.floor(days / 7) * plan.weekdays.length
    + plan.weekdays.filter(day => (day - startDay + 7) % 7 < days % 7).length;
  const first = index * plan.daily + 1;
  if (first > plan.total) return;
  const last = Math.min(plan.total, first + plan.daily - 1);
  const read = history.find(day => day.date === date && bookKey(day.book) === bookKey(plan.book));
  const done = read?.pages.filter(page => page >= first && page <= last).length ?? 0;
  const target = last - first + 1;
  return { first, last, done, target, percent: Math.floor(100 * done / target) };
}

export function mergeHistory(rows: ReadingSession[]): ReadingDay[] {
  const groups = new Map<string, { day: ReadingDay; pages: Set<number> }>();
  for (const row of rows) {
    const key = row.date + bookKey(row.book);
    let group = groups.get(key);
    if (!group) {
      group = { day: { date: row.date, book: row.book, elapsed: 0, pages: [], visits: [], clips: 0 }, pages: new Set() };
      groups.set(key, group);
    }
    group.day.elapsed += row.elapsed;
    const legacy = !row.opened && group.day.visits.find(visit => !visit.opened);
    if (legacy) legacy.elapsed += row.elapsed;
    else group.day.visits.push({ opened: row.opened ?? null, elapsed: row.elapsed });
    for (const page of row.pages) group.pages.add(page);
  }
  return Array.from(groups.values(), ({ day, pages }) => {
    day.pages = [...pages].sort((a, b) => a - b);
    day.visits.sort((a, b) => (a.opened ?? '').localeCompare(b.opened ?? ''));
    return day;
  });
}
