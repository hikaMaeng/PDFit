import type { Pool } from 'pg';
import type { CalendarMonth, ReadingBook, ReadingDay, ReadingPlan, ReadingReport, PlanInput } from '../../common/protocol/calendar/index.js';
import { mergeHistory } from '../../common/protocol/calendar/schedule.js';

export const calendarSchema = `
  CREATE TABLE IF NOT EXISTS reading_sessions (
    day date NOT NULL, session_id uuid NOT NULL, folder text NOT NULL, filename text NOT NULL,
    source text NOT NULL, total integer NOT NULL, elapsed integer NOT NULL, pages integer[] NOT NULL,
    PRIMARY KEY(day,session_id)
  );
  CREATE TABLE IF NOT EXISTS reading_plans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), folder text NOT NULL, filename text NOT NULL,
    source text NOT NULL, start_day date NOT NULL, end_day date NOT NULL,
    weekdays smallint[] NOT NULL, daily integer NOT NULL, total integer NOT NULL
  );
`;

const book = "json_build_object('folder',folder,'filename',filename,'source',source) AS book";

export class CalendarStore {
  constructor(private readonly pool: Pool) {}

  async month(first: string): Promise<CalendarMonth> {
    const [sessions, plans] = await Promise.all([
      this.pool.query<ReadingDay>(`SELECT day::text AS date, ${book}, elapsed, pages FROM reading_sessions
        WHERE day >= $1::date AND day < $1::date + interval '1 month' ORDER BY day,filename`, [first]),
      this.pool.query<ReadingPlan>(`SELECT id, ${book}, start_day::text AS start, weekdays, daily, total
        FROM reading_plans WHERE end_day >= $1::date AND start_day < $1::date + interval '1 month'
        ORDER BY start_day,filename,id`, [first]),
    ]);
    return { history: mergeHistory(sessions.rows), plans: plans.rows };
  }

  async books(query: string) {
    const result = await this.pool.query<ReadingBook>(`
      SELECT folder, filename, '' AS source FROM books WHERE available AND size>0
        AND strpos(lower(folder || '/' || filename), lower($1))>0
      UNION ALL
      (SELECT DISTINCT ON (source) folder, filename, source FROM reading_sessions WHERE source<>''
        AND strpos(lower(folder || '/' || filename), lower($1))>0 ORDER BY source, day DESC)
      ORDER BY filename,folder LIMIT 100`, [query]);
    return result.rows;
  }

  async externalCount(source: string) {
    const result = await this.pool.query<{ total: number }>(
      'SELECT total FROM reading_sessions WHERE source=$1 ORDER BY day DESC LIMIT 1', [source]);
    return result.rows[0]?.total;
  }

  async report({ date, session, book, total, elapsed, pages }: ReadingReport) {
    // A retry or a slow keepalive can arrive after a newer cumulative snapshot.
    await this.pool.query(`INSERT INTO reading_sessions AS s(day,session_id,folder,filename,source,total,elapsed,pages)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT(day,session_id) DO UPDATE SET elapsed=greatest(s.elapsed,excluded.elapsed),
        pages=ARRAY(SELECT DISTINCT p FROM unnest(s.pages || excluded.pages) p)`,
    [date, session, book.folder, book.filename, book.source, total, elapsed, pages]);
  }

  async save({ book, start, weekdays, daily, total }: PlanInput, end: string, id?: string) {
    const values = [book.folder, book.filename, book.source, start, end, weekdays, daily, total];
    const result = id
      ? await this.pool.query(`UPDATE reading_plans SET folder=$1,filename=$2,source=$3,start_day=$4,
          end_day=$5,weekdays=$6,daily=$7,total=$8 WHERE id=$9`, [...values, id])
      : await this.pool.query(`INSERT INTO reading_plans(folder,filename,source,start_day,end_day,weekdays,daily,total)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, values);
    return result.rowCount === 1;
  }

  async remove(id: string) {
    await this.pool.query('DELETE FROM reading_plans WHERE id=$1', [id]);
  }
}
