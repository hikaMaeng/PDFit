import type { Pool } from 'pg';
import type { RoboMessage } from '../../common/protocol/book-bot/robo.js';
import type { BookBotSessionSummary } from '../../common/protocol/book-bot/index.js';
import type { MetadataStore } from '../../shared/index.js';
import { bookTitleFromFilename } from '../services/tagSuggestion.js';
import type { BookBotScanJob } from '../book-bot/types.js';
import type { BookBotClip, BookBotClipSummary, BookBotHistorySummary, BookBotPage, BookBotPageRange, BookBotStore, BookBotStoredSession, BookBotStoredTurn } from '../book-bot/types.js';

// See docs/book-bot.md#storage.
export const bookBotSchema = `
  CREATE TABLE IF NOT EXISTS book_robo_messages (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    folder TEXT NOT NULL, filename TEXT NOT NULL,
    page INTEGER NOT NULL CHECK (page > 0), body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  ALTER TABLE book_robo_messages ADD COLUMN IF NOT EXISTS quiz JSONB;
  ALTER TABLE book_robo_messages ADD COLUMN IF NOT EXISTS commented_at TIMESTAMPTZ;
  CREATE INDEX IF NOT EXISTS idx_book_robo_latest ON book_robo_messages (folder, filename, id DESC);
  CREATE TABLE IF NOT EXISTS book_bot_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    folder TEXT NOT NULL,
    filename TEXT NOT NULL,
    title TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    turns JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(turns) = 'array'),
    FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  ALTER TABLE book_bot_sessions ADD COLUMN IF NOT EXISTS history_summary JSONB;
  CREATE TABLE IF NOT EXISTS book_bot_scan_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), session UUID NOT NULL REFERENCES book_bot_sessions(id) ON DELETE CASCADE,
    turn UUID NOT NULL, page INTEGER NOT NULL, revision TEXT NOT NULL, question TEXT NOT NULL, ok BOOLEAN,
    queued_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), UNIQUE(session, turn, page)
  );
  ALTER TABLE book_bot_scan_jobs ADD COLUMN IF NOT EXISTS language TEXT;
  CREATE INDEX IF NOT EXISTS idx_book_bot_sessions_latest
    ON book_bot_sessions (folder, filename, created_at DESC, id DESC);
  CREATE TABLE IF NOT EXISTS book_bot_clip_descriptions (
    clip_id UUID PRIMARY KEY REFERENCES bookmarks (id) ON DELETE CASCADE,
    model_key TEXT NOT NULL,
    body TEXT NOT NULL
  );
`;

type SessionRow = { id: string; title: string | null; created_at: Date; turns: BookBotStoredTurn[]; history_summary: BookBotHistorySummary | null };
const columns = 'id, title, created_at';

function summary(row: SessionRow): BookBotSessionSummary {
  return { id: row.id, title: row.title, createdAt: row.created_at.toISOString() };
}

function session(row?: SessionRow): BookBotStoredSession | null {
  return row ? { ...summary(row), turns: row.turns, historySummary: row.history_summary } : null;
}

function pageRangeBounds(ranges: BookBotPageRange[]) {
  return [ranges.map(({ first }) => first), ranges.map(({ last }) => last)];
}

const withinRanges = `EXISTS (
  SELECT 1 FROM unnest($3::int[], $4::int[]) AS scope(first_page, last_page)
  WHERE page_index >= scope.first_page - 1
    AND (scope.last_page IS NULL OR page_index < scope.last_page)
)`;

export function createPostgresBookBot(db: Pool, metadata: MetadataStore): BookBotStore {
  return {
    robo: {
      async latest({ folder, filename }, limit, before) {
        const { rows } = await db.query<RoboMessage>(`
          SELECT id::text AS id, page, body AS text, quiz, commented_at IS NOT NULL AS commented FROM book_robo_messages m
          WHERE (folder, filename) = ($1, $2) AND ($3::bigint IS NULL OR m.id < $3)
          ORDER BY m.id DESC LIMIT $4`, [folder, filename, before ?? null, limit]);
        return rows;
      },
      async save({ folder, filename }, page, text, quiz) {
        const { rows } = await db.query<RoboMessage>(`
          INSERT INTO book_robo_messages(folder, filename, page, body, quiz) VALUES ($1, $2, $3, $4, $5)
          RETURNING id::text AS id, page, body AS text, quiz`, [folder, filename, page, text, quiz ?? null]);
        return rows[0];
      },
      async excerpts({ folder, filename }, page, anchor) {
        // Take nearby prose and a rotating sample from elsewhere in this revision.
        const { rows } = await db.query<BookBotPage>(`
          SELECT DISTINCT p.page, p.text FROM unnest(ARRAY[$3::int, $4::int]) AS target(n)
          CROSS JOIN LATERAL (
            SELECT o.page_index + 1 AS page, left(o.body, 700) AS text
            FROM book_page_ocr_search o JOIN books b USING (folder, filename)
            WHERE (o.folder, o.filename) = ($1, $2) AND o.page_index <> $3 - 1
              AND o.source_size = b.size AND o.source_modified_at = b.modified_at AND length(o.body) >= 120
            ORDER BY abs(o.page_index + 1 - target.n), o.page_index LIMIT 2
          ) p`, [folder, filename, page, anchor]);
        return rows;
      },
    },
    scanJobs: {
      async enqueue(session, turn, page, revision, question, language) {
        const { rows } = await db.query<BookBotScanJob>(`
          WITH job AS (INSERT INTO book_bot_scan_jobs(session, turn, page, revision, question, language) VALUES($1,$2,$3,$4,$5,$6)
            ON CONFLICT(session, turn, page) DO UPDATE SET turn=EXCLUDED.turn RETURNING *)
          SELECT job.*, s.folder, s.filename FROM job JOIN book_bot_sessions s ON s.id=job.session`, [session, turn, page, revision, question, language ?? null]);
        return rows[0];
      },
      async pending() {
        const { rows } = await db.query<BookBotScanJob>(`SELECT j.*, s.folder, s.filename FROM book_bot_scan_jobs j
          JOIN book_bot_sessions s ON s.id=j.session ORDER BY j.queued_at,j.id`);
        return rows;
      },
      async completed(id, ok) { await db.query('UPDATE book_bot_scan_jobs SET ok=$2 WHERE id=$1', [id, ok]); },
      async saveReply(session, id, reply) {
        await db.query(`UPDATE book_bot_sessions SET turns=(
          SELECT jsonb_agg(CASE WHEN item->>'id'=$2 THEN item || $3::jsonb ELSE item END ORDER BY position)
          FROM jsonb_array_elements(turns) WITH ORDINALITY AS t(item, position))
          WHERE id=$1 AND turns @> $4::jsonb`, [session, id, JSON.stringify(reply), JSON.stringify([{ id }])]);
      },
      async finish(id) { await db.query('DELETE FROM book_bot_scan_jobs WHERE id=$1', [id]); },
    },
    async list({ folder, filename }) {
      const { rows } = await db.query<SessionRow>(`
        SELECT ${columns} FROM book_bot_sessions
        WHERE (folder, filename) = ($1, $2) ORDER BY created_at DESC, id DESC
      `, [folder, filename]);
      return rows.map(summary);
    },
    async get({ folder, filename }, id) {
      const { rows } = await db.query<SessionRow>(`
        SELECT ${columns}, turns, history_summary FROM book_bot_sessions
        WHERE (folder, filename) = ($1, $2) AND ($3::uuid IS NULL OR id = $3)
        ORDER BY created_at DESC, id DESC LIMIT 1
      `, [folder, filename, id ?? null]);
      return session(rows[0]);
    },
    async create({ folder, filename }, id) {
      const { rows } = await db.query<SessionRow>(`
        INSERT INTO book_bot_sessions AS existing (id, folder, filename)
        SELECT $3, folder, filename FROM books WHERE (folder, filename) = ($1, $2)
        ON CONFLICT (id) DO UPDATE SET id = existing.id
        WHERE (existing.folder, existing.filename) = (EXCLUDED.folder, EXCLUDED.filename)
        RETURNING ${columns}, turns, history_summary
      `, [folder, filename, id]);
      return session(rows[0]);
    },
    async saveTurn({ folder, filename }, sessionId, revision, turn, title, historySummary) {
      const turns = JSON.stringify([turn]);
      const { rows } = sessionId === null
        ? await db.query<SessionRow>(`
          INSERT INTO book_bot_sessions (id, folder, filename, title, turns)
          SELECT $3, folder, filename, $4, $5::jsonb FROM books WHERE (folder, filename) = ($1, $2)
          ON CONFLICT (id) DO NOTHING RETURNING ${columns}, turns, history_summary
        `, [folder, filename, turn.id, title, turns])
        : await db.query<SessionRow>(`
          UPDATE book_bot_sessions SET turns = turns || $4::jsonb, title = COALESCE(title, $5),
            history_summary = COALESCE($8::jsonb, history_summary)
          WHERE (folder, filename) = ($1, $2) AND id = $3
            AND jsonb_array_length(turns) = $6 AND NOT turns @> $7::jsonb
          RETURNING ${columns}, turns, history_summary
        `, [folder, filename, sessionId, turns, title, revision, JSON.stringify([{ id: turn.id }]),
          historySummary && JSON.stringify(historySummary)]);
      return session(rows[0]);
    },
    async source({ folder, filename }) {
      const book = await db.query('SELECT 1 FROM books WHERE (folder, filename) = ($1, $2)', [folder, filename]);
      if (!book.rowCount) return null;
      const outline = await (metadata.getBookOutline?.(folder, filename) ?? null);
      return { title: bookTitleFromFilename(filename), outline };
    },
    async relatedBooks({ folder, filename }) {
      const { rows } = await db.query<{ folder: string; filename: string; sharedTags: string[] }>(`
        SELECT b.folder, b.filename, array_agg(t.name ORDER BY t.name) AS "sharedTags"
        FROM book_tags origin JOIN book_tags related USING (tag_id)
        JOIN books b ON (b.folder, b.filename) = (related.folder, related.filename)
        JOIN tags t ON t.id = origin.tag_id
        WHERE (origin.folder, origin.filename) = ($1, $2)
          AND (b.folder, b.filename) <> ($1, $2)
        GROUP BY b.folder, b.filename
        ORDER BY count(*) DESC, b.folder, b.filename LIMIT 10
      `, [folder, filename]);
      return rows.map((row) => ({ ...row, title: bookTitleFromFilename(row.filename) }));
    },
    async findBooks(name, folder) {
      const { rows } = await db.query<{ folder: string; filename: string }>(`
        SELECT folder, filename FROM books
        WHERE ($2::text IS NULL OR folder = $2)
          AND (lower(normalize(filename)) = lower(normalize($1))
            OR lower(btrim(regexp_replace(regexp_replace(normalize(filename), '[.]pdf$', '', 'i'),
              '[_[:space:]]+', ' ', 'g'))) = lower($3))
        ORDER BY folder, filename LIMIT 10
      `, [name, folder ?? null, bookTitleFromFilename(name)]);
      return rows.map((row) => ({ ...row, title: bookTitleFromFilename(row.filename) }));
    },
    async pages({ folder, filename }, ranges) {
      if (!ranges.length) return [];
      const { rows } = await db.query<BookBotPage>(`
        SELECT o.page_index + 1 AS page, o.body AS text
        FROM book_page_ocr_search o JOIN books b USING (folder, filename)
        WHERE (o.folder, o.filename) = ($1, $2)
          AND o.source_size = b.size AND o.source_modified_at = b.modified_at
          AND o.body <> '' AND ${withinRanges}
        ORDER BY o.page_index
      `, [folder, filename, ...pageRangeBounds(ranges)]);
      return rows;
    },
    async clips({ folder, filename }, ranges) {
      const { rows } = await db.query<BookBotClip>(`
        SELECT b.id, b.page_index + 1 AS page, b.created_at::text AS "createdAt",
          CASE WHEN b.ocr_status = 'done' THEN b.ocr_text END AS ocr,
          b.comment, d.body AS "imageDescription"
        FROM bookmarks b LEFT JOIN book_bot_clip_descriptions d ON b.id = d.clip_id
        WHERE (b.folder, b.filename) = ($1, $2)
          AND NOT b.page_deleted
          AND (cardinality($3::int[]) = 0 OR ${withinRanges})
        ORDER BY b.page_index, b.created_at, b.id
      `, [folder, filename, ...pageRangeBounds(ranges)]);
      return rows;
    },
    async listClips({ folder, filename }, page, offset, limit) {
      const { rows } = await db.query<BookBotClipSummary>(`
        SELECT id, CASE WHEN page_deleted THEN NULL ELSE page_index + 1 END AS page,
          created_at::text AS "createdAt", ocr_status AS "ocrStatus", COALESCE(btrim(comment) <> '', false) AS "hasComment"
        FROM bookmarks WHERE (folder, filename) = ($1, $2)
          AND ($3::int IS NULL OR (NOT page_deleted AND page_index = $3 - 1))
        ORDER BY page_deleted, page_index, created_at, id LIMIT $4 OFFSET $5
      `, [folder, filename, page, limit, offset]);
      return rows;
    },
    async markEditApplied({ folder, filename }, sessionId, turnId) {
      const { rowCount } = await db.query(`
        UPDATE book_bot_sessions SET turns = (
          SELECT jsonb_agg(CASE WHEN item->>'id' = $4 THEN (item #- '{preparedEdit,operation,assets}') || '{"editApplied":true}'::jsonb ELSE item END ORDER BY position)
          FROM jsonb_array_elements(turns) WITH ORDINALITY AS t(item, position)
        ) WHERE (folder, filename) = ($1, $2) AND id = $3 AND turns @> $5::jsonb
      `, [folder, filename, sessionId, turnId, JSON.stringify([{ id: turnId }])]);
      if (!rowCount) throw new Error('Bot edit turn not found');
    },
    async comments({ folder, filename }) {
      const { rows } = await db.query<{ id: string; body: string; created_at: Date }>(`
        SELECT id, body, created_at FROM book_comments
        WHERE (folder, filename) = ($1, $2) ORDER BY created_at, id
      `, [folder, filename]);
      return rows.map(({ id, body, created_at }) => ({ id, body, createdAt: created_at.toISOString() }));
    },
  };
}
