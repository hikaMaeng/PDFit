import test from 'node:test';
import assert from 'node:assert/strict';
import { isReport, isPlan, parseCalendar, validDate } from '../dist/common/protocol/calendar/index.js';
import { assignmentDate, assignment, mergeHistory } from '../dist/common/protocol/calendar/schedule.js';
import { ReadingClock } from '../dist/front/model/calendar/clock.js';

const book = { folder: 'test', filename: 'calendar.pdf', source: '' };
const session = '01010101-1111-2222-3333-123456789012';
const noon = new Date(2026, 11, 22, 12).getTime();
const plan = { book, start: '2026-12-26', weekdays: [1, 3, 5], daily: 4, total: 14 };

test('skip excluded start day and finish on a partial day in the next year', () => {
  const dates = ['2026-12-28','2026-12-30','2027-01-01','2027-01-04'];
  assert.deepEqual(dates.map((_, i) => assignmentDate(plan, i)), dates);
  assert.equal(assignment(plan, plan.start, []), undefined);
  assert.equal(assignment(plan, '2026-12-29', []), undefined);
  assert.equal(assignment(plan, '2027-01-06', []), undefined);
  assert.deepEqual(assignment(plan, dates[3], []), { first: 13, last: 14, target: 2, done: 0, percent: 0 });
});

test('sum visits, deduplicate pages, count only assigned pages of the same book and day', () => {
  const visit = { book, date: '2026-12-30', elapsed: 100, pages: [2, 5, 9] };
  const history = mergeHistory([visit, { ...visit, elapsed: 200, pages: [5, 7, 10] },
    { ...visit, book: { ...book, folder: 'elsewhere' }, pages: [6] },
    { ...visit, date: '2026-12-29', pages: [8] }]);
  assert.deepEqual(history[0], { ...visit, elapsed: 300, pages: [2, 5, 7, 9, 10] });
  assert.deepEqual(assignment(plan, visit.date, history), { first: 5, last: 8, target: 4, done: 2, percent: 50 });
});

test('focus, pause, background narration, visible spread and jump without intervening pages', () => {
  const reports = [];
  const clock = new ReadingClock(book, session, r => reports.push(r));
  clock.sample(noon, 20, [1, 2], true);
  clock.sample(noon + 5000, 20, [1, 2], false);
  clock.sample(noon + 10000, 20, [3, 4], false, 8);
  clock.sample(noon + 17000, 20, [11], false);
  clock.sample(noon + 30000, 20, [13], true, 13);
  clock.sample(noon + 34000, 20, [], false);
  assert.deepEqual(reports.map(r => r.elapsed), [5000, 12000, 16000]);
  assert.deepEqual(reports[2].pages, [1, 2, 8, 13]);
  assert.ok(reports.every(isReport));
});

test('split a live page at local midnight', () => {
  const reports = [];
  const clock = new ReadingClock(book, session, r => reports.push(r));
  const midnight = new Date(2027, 0, 1).getTime();
  clock.sample(midnight - 5000, 5, [2], true);
  clock.sample(midnight + 3000, 5, [3], true);
  clock.flush();
  assert.deepEqual(reports.map(r => [r.date, r.elapsed, r.pages]), [
    ['2026-12-31', 5000, [2]], ['2027-01-01', 3000, [2, 3]],
  ]);
});

test('reject invalid dates, weekdays, page counts and reports', () => {
  assert.ok(validDate('2028-02-29'));
  assert.ok(!validDate('2027-02-29'));
  for (const patch of [{ weekdays: [] }, { weekdays: [0, 0] }, { weekdays: [7] }, { daily: 0 }, { daily: 1.5 }, { total: -1 }]) {
    assert.ok(!isPlan({ ...plan, ...patch }));
  }
  assert.ok(!isReport({ book, session, date: plan.start, elapsed: 300, pages: [8], total: 7 }));
  assert.throws(() => parseCalendar({ history: [], plans: [plan] }));
});
