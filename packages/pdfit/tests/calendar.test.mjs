import test from 'node:test';
import assert from 'node:assert/strict';
import { isReport, isPlan, parseCalendar, validDate } from '../dist/common/protocol/calendar/index.js';
import { assignmentDate, assignment, mergeHistory } from '../dist/common/protocol/calendar/schedule.js';
import { dayInfo, pageRanges, readingMinutes } from '../dist/front/model/calendar/day.js';
import { ReadingClock } from '../dist/front/model/calendar/clock.js';
import { readingBookLink } from '../dist/front/model/calendar/bookLink.js';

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
  assert.deepEqual(history[0], { ...visit, elapsed: 300, pages: [2, 5, 7, 9, 10], clips: 0, visits: [{ opened: null, elapsed: 100 }, { opened: null, elapsed: 200 }] });
  assert.deepEqual(assignment(plan, visit.date, history), { first: 5, last: 8, target: 4, done: 2, percent: 50 });
});

test('focus, pause, background narration, visible spread and jump without intervening pages', () => {
  const reports = [];
  const clock = new ReadingClock(book, () => crypto.randomUUID(), r => reports.push(r));
  clock.sample(noon, 20, [1, 2], true);
  clock.sample(noon + 5000, 20, [1, 2], false);
  clock.sample(noon + 10000, 20, [3, 4], false, 8);
  clock.sample(noon + 17000, 20, [11], false);
  clock.sample(noon + 30000, 20, [13], true, 13);
  clock.sample(noon + 34000, 20, [], false);
  assert.deepEqual(reports.map(r => r.elapsed), [5000, 7000, 4000]);
  assert.equal(new Set(reports.map(r => r.session)).size, 3);
  const [day] = mergeHistory(reports);
  assert.equal(day.elapsed, 16000);
  assert.deepEqual(day.pages, [1, 2, 8, 13]);
  assert.ok(reports.every(isReport));
  assert.deepEqual(reports.map(r => r.opened), ['12:00:00.000', '12:00:10.000', '12:00:30.000']);
  assert.ok(!isReport({ ...reports[0], opened: '24:15' }));
});

test('returning after exactly two minutes merges cumulative sessions without crediting the pause', () => {
  const reports = [];
  const clock = new ReadingClock(book, () => crypto.randomUUID(), r => reports.push(r));
  clock.sample(noon, 20, [1], true);
  clock.sample(noon + 15000, 20, [2], true);
  clock.flush();
  clock.sample(noon + 60000, 20, [], false);
  clock.sample(noon + 180000, 20, [2], true);
  clock.sample(noon + 240000, 20, [3], true);
  clock.sample(noon + 300000, 20, [], false);
  assert.equal(reports[0].session, reports[1].session);
  assert.notEqual(reports[1].session, reports[2].session);
  assert.deepEqual(reports.map(r => r.elapsed), [15000, 60000, 120000]);
  const [day] = mergeHistory(reports.slice(1).reverse());
  assert.deepEqual(day.visits, [{ opened: '12:00', elapsed: 180000 }]);
  assert.deepEqual(day.pages, [1, 2, 3]);
  assert.equal(day.elapsed, 180000);
});

test('chain visits by the previous end with millisecond precision and keep unknown times separate', () => {
  const row = { book, date: '2026-12-22', pages: [1], elapsed: 30000 };
  const [day] = mergeHistory([row, ...['10:07:30.100','10:05:00.099','10:02:30.099','10:00:00.100']
    .map(opened => ({ ...row, opened }))]);
  assert.deepEqual(day.visits, [{ opened: '10:00', elapsed: 90000 }, { opened: '10:07', elapsed: 30000 },
    { opened: null, elapsed: 30000 }]);
  assert.equal(day.elapsed, 150000);
});

test('use the last active instant even if a short blur reduced credited time', () => {
  const reports = new Map();
  const clock = new ReadingClock(book, () => crypto.randomUUID(), r => reports.set(r.session, r));
  clock.sample(noon, 10, [1], true);
  clock.sample(noon + 5000, 10, [], false);
  clock.sample(noon + 5700, 10, [2], true);
  clock.sample(noon + 10000, 10, [], false);
  clock.sample(noon + 130000, 10, [3], true);
  clock.sample(noon + 135000, 10, [], false);
  const rows = [...reports.values()];
  assert.equal(rows[0].span, 10000);
  assert.ok(!isReport({ ...rows[0], span: 100 }));
  assert.deepEqual(mergeHistory(rows)[0].visits, [{ opened: '12:00', elapsed: 14300 }]);
});

test('manual joins apply only to adjacent boundaries and preserve the last automatic end', () => {
  const ids = Array.from({ length: 4 }, () => crypto.randomUUID());
  const rows = ['09:00', '09:03', '10:00', '10:03'].map((opened, i) =>
    ({ book, date: '2026-12-22', pages: [i + 1], elapsed: 60000, opened, session: ids[i] }));
  const boundary = { previous: ids[1], current: ids[2] };
  const [day] = mergeHistory(rows);
  assert.deepEqual(day.visits[1].merge, boundary);
  rows[2].mergedWith = ids[0];
  assert.deepEqual(mergeHistory(rows)[0], day);
  rows[2].mergedWith = ids[1];
  const [combined] = mergeHistory(rows);
  assert.deepEqual(combined, { ...day, visits: [{ opened: '09:00', elapsed: 240000, undo: boundary }] });
  assert.deepEqual(parseCalendar({ history: [combined], plans: [] }).history[0], combined);
  combined.visits[0].undo.current = 'bad';
  assert.throws(() => parseCalendar({ history: [combined], plans: [] }));
});

test('a preview handoff and uninterrupted narration through blur do not split a visit', () => {
  const reports = [];
  const clock = new ReadingClock(book, () => crypto.randomUUID(), r => reports.push(r));
  clock.sample(noon, 12, [1], true);
  clock.sample(noon + 1000, 0, [], true);
  clock.sample(noon + 1100, 12, [1], true);
  clock.sample(noon + 2000, 12, [], false, 2);
  clock.sample(noon + 10000, 12, [3], true, 2);
  clock.sample(noon + 20000, 12, [], false);
  assert.equal(new Set(reports.map(r => r.session)).size, 1);
  assert.equal(reports.at(-1).elapsed, 19900);
  assert.deepEqual(reports.at(-1).pages, [1, 2, 3]);
  assert.ok(isReport({ ...reports[0], opened: '10:30' }));
  assert.ok(!isReport({ ...reports[0], opened: '10:30:60.000' }));
});

test('a reused window reports each open command, without double counting the accompanying focus', () => {
  const reports = [];
  const clock = new ReadingClock(book, () => crypto.randomUUID(), r => reports.push(r));
  clock.sample(noon, 10, [1], true);
  clock.sample(noon + 60000, 10, [2], true, undefined, true);
  clock.sample(noon + 75000, 10, [2], false);
  clock.sample(noon + 80000, 10, [2], true);
  clock.sample(noon + 80030, 10, [2], false);
  clock.sample(noon + 80050, 10, [2], true, undefined, true);
  clock.sample(noon + 80100, 10, [2], false);
  clock.sample(noon + 80130, 10, [2], true);
  clock.sample(noon + 85000, 10, [], false);
  clock.sample(noon + 95000, 10, [2], false, undefined, true);
  clock.flush();
  clock.sample(noon + 96000, 10, [2], true);
  clock.sample(noon + 98000, 10, [], false);
  const visits = [...new Map(reports.map(r => [r.session, r])).values()];
  assert.deepEqual(visits.map(r => r.elapsed), [60000, 15000, 4950, 2000]);
  assert.deepEqual(visits.map(r => r.opened), ['12:00:00.000','12:01:00.000','12:01:20.000','12:01:35.000']);
});

test('transient focus when a window closes does not create another visit', () => {
  const reports = [];
  const clock = new ReadingClock(book, () => crypto.randomUUID(), r => reports.push(r));
  clock.sample(noon, 10, [1], true);
  clock.sample(noon + 5000, 10, [1], false);
  clock.sample(noon + 10000, 10, [1], true);
  clock.sample(noon + 10100, 10, [], false);
  clock.flush();
  assert.equal(reports.length, 1);
  clock.sample(noon + 20000, 10, [2], true);
  clock.sample(noon + 23000, 10, [], false);
  assert.deepEqual(reports.map(r => r.elapsed), [5000, 3000]);
  assert.ok(reports.every(isReport));
});

test('split a live page at local midnight', () => {
  const reports = [];
  const clock = new ReadingClock(book, () => crypto.randomUUID(), r => reports.push(r));
  const midnight = new Date(2027, 0, 1).getTime();
  clock.sample(midnight - 5000, 5, [2], true);
  clock.sample(midnight + 3000, 5, [3], true);
  clock.flush();
  assert.deepEqual(reports.map(r => r.opened), ['23:59:55.000', '00:00:00.000']);
  assert.deepEqual(reports.map(r => [r.date, r.elapsed, r.pages]), [
    ['2026-12-31', 5000, [2]], ['2027-01-01', 3000, [2, 3]],
  ]);
});

test('group multiple openings, keep undated duration, and sort page numbers into contiguous runs', () => {
  const row = { date: '2026-12-22', book, pages: [58, 57, 119, 121, 120, 1], elapsed: 60000 };
  const history = mergeHistory([{ ...row, opened: '16:20' }, row, { ...row, opened: '09:00', pages: [1, 4, 5, 56] }]);
  assert.deepEqual(history[0].visits.map(v => v.opened), ['09:00', '16:20', null]);
  assert.equal(history[0].elapsed, 180000);
  assert.equal(pageRanges(history[0].pages), '1, 4–5, 56–58, 119–121');
  assert.equal(pageRanges([4,4,2,1,3,7]), '1–4, 7');
  assert.throws(() => parseCalendar({ history: [{ ...history[0], clips: -1 }], plans: [] }));
});

test('show short visits without losing the full-day total', () => {
  assert.deepEqual([0, 1500, 59999, 60000, 119999, 120000].map(readingMinutes), [0, '<1', '<1', 1, 1, 2]);
});

test('count goals separately and display each planned book with its own history', () => {
  const date = '2026-12-28';
  const other = { ...book, folder: 'second' };
  const plans = [{ ...plan, id: session }, { ...plan, id: 'other', book: other }];
  const history = mergeHistory([{ date, book, elapsed: 1000, pages: [1,2,3,4] },
    { date, book: other, elapsed: 2000, pages: [1,3,5,6] },
    { date, book: { ...book, folder: 'third' }, elapsed: 3000, pages: [9] }]);
  const day = dayInfo(date, { history, plans }, date);
  assert.deepEqual([day.completed, day.incomplete, day.other.length], [1, 1, 1]);
  assert.equal(day.plans[1].done, 2);
  assert.equal(day.plans[1].read.elapsed, 2000);
  const future = dayInfo(date, { history: [], plans }, '2026-12-27');
  assert.equal(future.incomplete, 0);
  assert.equal(future.plans[0].complete, undefined);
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

test('a recorded book opens where its library card does', () => {
  const local = readingBookLink(book);
  assert.equal(local.href, '/viewer/test/calendar.pdf');
  assert.deepEqual(local.request, { folder: 'test', filename: 'calendar.pdf', driveFileId: undefined, sample: false });
  assert.equal(readingBookLink({ ...book, source: 'drive:abc' }).href, '/viewer/test/calendar.pdf?driveFileId=abc');
  assert.equal(readingBookLink({ ...book, source: 'sample:abc' }).href, '/viewer/test/calendar.pdf?driveFileId=abc&sample=1');
  assert.equal(readingBookLink({ ...book, source: 'sample:undefined' }).href, '/viewer/test/calendar.pdf?sample=1');
  assert.deepEqual(readingBookLink({ ...book, source: 'drive:abc', mountId: session }),
    { href: '/viewer/drive/' + session + '/abc?name=calendar.pdf&folderName=test' });
});
