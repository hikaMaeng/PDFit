import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CalendarStore, calendarSchema } from '../dist/server/calendar/store.js';
import { schemaPool } from './fixtures/schemaPool.mjs';

test('calendar merges survive new reports and reloads, and undo preserves all sessions',
  { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async t => {
    const pool = await schemaPool(t);
    await pool.query(calendarSchema);
    await pool.query('CREATE TABLE bookmarks (created_at timestamptz, folder text, filename text)');
    const store = new CalendarStore(pool);
    const date = '2026-12-27';
    const book = { folder: 'one', filename: 'a.pdf', source: '' };
    const rows = ['01:00:00.900', '01:03:00.900', '01:06:00.901', '01:20:00.000'].map((opened, i) =>
      ({ date, book, session: randomUUID(), opened, total: 10, elapsed: 60000, pages: [i + 1] }));
    for (const row of rows) await store.report(row);
    const other = randomUUID();
    await store.report({ ...rows[3], book: { ...book, folder: 'two' }, session: other });
    const load = async () => (await new CalendarStore(pool).month('2026-12-01', 'UTC')).history.find(h => h.book.folder === 'one');
    const before = await load();
    assert.deepEqual(before.visits.map(v => v.elapsed), [120000, 60000, 60000]);
    const boundary = before.visits[1].merge;
    assert.equal(await store.merge(date, { ...boundary, current: other }, false), false);
    assert.equal(await store.merge(date, { ...boundary, previous: rows[0].session }, false), false);
    assert.equal(await store.merge('2026-12-26', boundary, false), false);
    assert.equal(await store.merge(date, boundary, false), true);
    await store.report({ ...rows[2], elapsed: 65000, span: 66000, pages: [5] });
    await store.report(rows[2]);
    const after = await load();
    assert.deepEqual(after.visits[0], { opened: '01:00', elapsed: 185000, undo: boundary });
    assert.equal(after.elapsed, 245000);
    assert.deepEqual(after.pages, [1, 2, 3, 4, 5]);
    assert.equal(await store.merge(date, after.visits[0].undo, true), true);
    assert.deepEqual((await load()).visits.map(v => v.elapsed), [120000, 65000, 60000]);
  });
