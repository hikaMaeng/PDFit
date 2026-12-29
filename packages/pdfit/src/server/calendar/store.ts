import type { Pool } from 'pg';
import type { CalendarMonth, ReadingBook, VisitBoundary, ReadingPlan, ReadingReport, PlanInput } from '../../common/protocol/calendar/index.js';
import { bookKey } from '../../common/protocol/calendar/index.js';
import { mergeHistory, type HistoryRow } from '../../common/protocol/calendar/schedule.js';

export const visitSchema = `
  ALTER TABLE reading_sessions ADD COLUMN IF NOT EXISTS span_ms integer;
  ALTER TABLE reading_sessions ADD COLUMN IF NOT EXISTS merged_with uuid;
`;

export const calendarSchema = `
  CREATE TABLE IF NOT EXISTS reading_sessions (
    day date NOT NULL, session_id uuid NOT NULL, folder text NOT NULL, filename text NOT NULL,
    source text NOT NULL, total integer NOT NULL, elapsed integer NOT NULL, pages integer[] NOT NULL,
    PRIMARY KEY(day,session_id)
  );
  ALTER TABLE reading_sessions ADD COLUMN IF NOT EXISTS opened time;
  ${visitSchema}
  CREATE TABLE IF NOT EXISTS reading_plans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), folder text NOT NULL, filename text NOT NULL,
    source text NOT NULL, start_day date NOT NULL, end_day date NOT NULL,
    weekdays smallint[] NOT NULL, daily integer NOT NULL, total integer NOT NULL
  );
`;

const book = "json_build_object('folder',folder,'filename',filename,'source',source) AS book";

export class CalendarStore {
  constructor(private readonly pool: Pool, private readonly localCatalog = false) {}

  async month(first: string, zone: string): Promise<CalendarMonth> {
    const [sessions, plans] = await Promise.all([
      this.pool.query<HistoryRow>(`SELECT day::text AS date, ${book}, elapsed, pages, to_char(opened,'HH24:MI:SS.MS') AS opened,
        session_id AS session, span_ms AS span, merged_with AS "mergedWith" FROM reading_sessions
        WHERE day >= $1::date AND day < $1::date + interval '1 month' ORDER BY day,filename,reading_sessions.opened,session_id`, [first]),
      this.pool.query<ReadingPlan>(`SELECT id, ${book}, start_day::text AS start, weekdays, daily, total
        FROM reading_plans WHERE end_day >= $1::date AND start_day < $1::date + interval '1 month'
        ORDER BY start_day,filename,id`, [first]),
    ]);
    const history = mergeHistory(sessions.rows);
    const books = [...history, ...plans.rows].map(row => row.book);
    const driveIds = [...new Set(books.filter(b => b.source.startsWith('drive:')).map(b => b.source.slice(6)))];
    // Use the creation day, not the all-time counter or a clip's last edit.
    const period = `created_at >= ($1::date::timestamp AT TIME ZONE $2)
        AND created_at < (($1::date + interval '1 month') AT TIME ZONE $2)`;
    const [mounts, clips] = await Promise.all([
      driveIds.length ? this.pool.query<{ id: string; mount_id: string }>(`
        SELECT DISTINCT ON (id) id,mount_id FROM free_drive_entries
        WHERE kind='pdf' AND id=ANY($1::text[]) ORDER BY id,mount_id`, [driveIds]) : undefined,
      history.length ? this.pool.query<ReadingBook & { date: string; count: number }>(`
        SELECT (created_at AT TIME ZONE $2)::date::text AS date, folder, filename, '' AS source, count(*)::int
        FROM bookmarks WHERE ${period} GROUP BY 1,2,3
        ${driveIds.length ? `UNION ALL
          SELECT (created_at AT TIME ZONE $2)::date::text, '', '', 'drive:' || filename, count(*)::int
          FROM free_drive_book_clips WHERE ${period} AND filename=ANY($3::text[]) GROUP BY 1,4` : ''}`,
      driveIds.length ? [first, zone, driveIds] : [first, zone]) : undefined,
    ]);
    if (mounts) {
      const ids = new Map(mounts.rows.map(row => ['drive:' + row.id, row.mount_id]));
      for (const item of books) item.mountId = ids.get(item.source);
    }
    if (clips) {
      const counts = new Map(clips.rows.map(row => [row.date + bookKey(row), row.count]));
      for (const day of history) day.clips = counts.get(day.date + bookKey(day.book)) ?? 0;
    }
    return { history, plans: plans.rows };
  }

  async books(query: string) {
    const result = await this.pool.query<ReadingBook>(`
      SELECT folder, filename, '' AS source FROM books WHERE available AND size>0
        AND strpos(lower(folder || '/' || filename), lower($1))>0
      UNION ALL
      (SELECT DISTINCT ON (source) folder, filename, source FROM reading_sessions WHERE source<>'' AND source NOT LIKE 'deleted:%'
        AND strpos(lower(folder || '/' || filename), lower($1))>0 ORDER BY source, day DESC)
      ORDER BY filename,folder LIMIT 100`, [query]);
    return result.rows;
  }

  async externalCount(source: string) {
    const result = await this.pool.query<{ total: number }>(
      'SELECT total FROM reading_sessions WHERE source=$1 ORDER BY day DESC LIMIT 1', [source]);
    return result.rows[0]?.total;
  }

  async report({ date, session, book, total, elapsed, pages, opened, span }: ReadingReport) {
    // A retry or a slow keepalive can arrive after a newer cumulative snapshot.
    await this.pool.query(`INSERT INTO reading_sessions AS s(day,session_id,folder,filename,source,total,elapsed,pages,opened,span_ms)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10
      ${this.localCatalog ? "WHERE $5<>'' OR EXISTS(SELECT FROM books WHERE folder=$3 AND filename=$4 AND available FOR SHARE)" : ''}
      ON CONFLICT(day,session_id) DO UPDATE SET elapsed=greatest(s.elapsed,excluded.elapsed),
        span_ms=greatest(s.span_ms,excluded.span_ms,excluded.elapsed,s.elapsed),
        opened=coalesce(s.opened,excluded.opened),
        pages=ARRAY(SELECT DISTINCT p FROM unnest(s.pages || excluded.pages) p)`,
    [date, session, book.folder, book.filename, book.source, total, elapsed, pages, opened, span]);
  }

  async merge(date: string, { previous, current }: VisitBoundary, undo: boolean) {
    // Check adjacency in the account database. A delayed report may have changed the order.
    const result = await this.pool.query(`WITH ordered AS (
        SELECT session_id, lag(session_id) OVER (
          PARTITION BY source, CASE WHEN source='' THEN folder END, CASE WHEN source='' THEN filename END
          ORDER BY opened, session_id) AS previous
        FROM reading_sessions WHERE day=$1 AND opened IS NOT NULL
      )
      UPDATE reading_sessions s SET merged_with=CASE WHEN $4 THEN NULL ELSE o.previous END
      FROM ordered o WHERE s.day=$1 AND s.session_id=o.session_id AND o.session_id=$2 AND o.previous=$3
        AND (NOT $4 OR s.merged_with=o.previous)`, [date, current, previous, undo]);
    return result.rowCount === 1;
  }

  async save({ book, start, weekdays, daily, total }: PlanInput, end: string, id?: string) {
    const values = [book.folder, book.filename, book.source, start, end, weekdays, daily, total];
    // The PDF may have been renamed or removed since the router counted its pages.
    const available = this.localCatalog && !book.source
      ? 'EXISTS (SELECT FROM books WHERE folder=$1 AND filename=$2 AND available FOR SHARE)'
      : 'true';
    const result = id
      ? await this.pool.query(`UPDATE reading_plans SET folder=$1,filename=$2,source=$3,start_day=$4,
          end_day=$5,weekdays=$6,daily=$7,total=$8 WHERE id=$9 AND ${available}`, [...values, id])
      : await this.pool.query(`INSERT INTO reading_plans(folder,filename,source,start_day,end_day,weekdays,daily,total)
          SELECT $1,$2,$3,$4,$5,$6,$7,$8 WHERE ${available}`, values);
    return result.rowCount === 1;
  }

  async remove(id: string) {
    await this.pool.query('DELETE FROM reading_plans WHERE id=$1', [id]);
  }
}
