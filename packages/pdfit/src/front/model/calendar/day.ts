import { bookKey, type CalendarMonth } from '../../../common/protocol/calendar/index.js';
import { assignment } from '../../../common/protocol/calendar/schedule.js';

export function readingMinutes(elapsed: number) {
  return elapsed > 0 && elapsed < 60000 ? '<1' : Math.floor(elapsed / 60000);
}

export function pageRanges(pages: number[]) {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const first = sorted[i];
    while (sorted[i + 1] === sorted[i] + 1) i++;
    ranges.push(first === sorted[i] ? String(first) : first + '–' + sorted[i]);
  }
  return ranges.join(', ');
}

export function dayInfo(date: string, data: CalendarMonth, today: string) {
  const history = data.history.filter(row => row.date === date);
  const byBook = new Map(history.map(row => [bookKey(row.book), row]));
  const plans = data.plans.flatMap(plan => {
    const progress = assignment(plan, date, history);
    if (!progress) return [];
    const read = byBook.get(bookKey(plan.book));
    const complete = date > today ? undefined : progress.done === progress.target;
    return [{ plan, read, complete, ...progress }];
  });
  const planned = new Set(plans.map(({ plan }) => bookKey(plan.book)));
  const other = history.filter(row => !planned.has(bookKey(row.book)));
  const completed = plans.filter(item => item.complete).length;
  const incomplete = plans.filter(item => item.complete === false).length;
  const target = plans.reduce((sum, item) => sum + item.target, 0);
  const done = plans.reduce((sum, item) => sum + item.done, 0);
  return { date, history, plans, other, completed, incomplete,
    percent: target && date <= today ? Math.floor(100 * done / target) : undefined };
}

export type CalendarDay = ReturnType<typeof dayInfo>;
