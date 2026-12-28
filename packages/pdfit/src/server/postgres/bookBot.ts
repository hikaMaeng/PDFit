import type { Pool } from 'pg';
import { isRoboLesson, type RoboMessage } from '../../common/protocol/book-bot/robo.js';
import type { MetadataStore } from '../../shared/index.js';
import { bookTitleFromFilename } from '../services/tagSuggestion.js';
import type { BookBotClip, BookBotPage, BookBotStore, RoboMeta, RoboTurn } from '../book-bot/types.js';
import { createPostgresRoboFeedback, roboMeta } from './roboFeedback.js';

// See docs/book-bot.md#storage. The session, scan job and clip description tables hold data
// saved by the removed chat bot; they stay so that nothing stored is lost.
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
  -- See docs/14-reader-signal-plan.md. Additive only: a running older server shares these tables.
  ALTER TABLE book_robo_messages ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'bubble';
  ALTER TABLE book_robo_messages ADD COLUMN IF NOT EXISTS meta JSONB NOT NULL DEFAULT '{}'::jsonb;
  ALTER TABLE book_robo_messages ADD COLUMN IF NOT EXISTS dismissed_at TIMESTAMPTZ;
  CREATE INDEX IF NOT EXISTS idx_book_robo_kept ON book_robo_messages USING gin ((meta->'used'));
  -- Reader reactions. Key event_key (client UUID, 'comment:<id>', 'noted:<id>', 'asked:<id>'); scope one book;
  -- rows leave with the book or the bubble. reflected_at marks what a reflection has read.
  CREATE TABLE IF NOT EXISTS book_robo_events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_key TEXT NOT NULL UNIQUE,
    folder TEXT NOT NULL, filename TEXT NOT NULL,
    message_id BIGINT REFERENCES book_robo_messages (id) ON DELETE CASCADE,
    type TEXT NOT NULL, detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), reflected_at TIMESTAMPTZ,
    FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_book_robo_events_message ON book_robo_events (message_id, type, id);
  CREATE INDEX IF NOT EXISTS idx_book_robo_events_book ON book_robo_events (folder, filename, id);
  CREATE INDEX IF NOT EXISTS idx_book_robo_events_fresh ON book_robo_events (id) WHERE reflected_at IS NULL AND type <> 'seen';
  -- Reader card. Scope: one book, or the reader when folder and filename are null. At most 6 active lines
  -- per book and 10 for the reader. Removed lines stay so that a line the reader deleted is not written again.
  CREATE TABLE IF NOT EXISTS book_robo_guides (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    folder TEXT, filename TEXT, CHECK ((folder IS NULL) = (filename IS NULL)),
    applies_to TEXT NOT NULL, instruction TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL CHECK (author IN ('robo', 'reader')),
    events JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(events) = 'array'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    removed_at TIMESTAMPTZ, removed_by TEXT,
    FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_book_robo_guides_book ON book_robo_guides (folder, filename, id);
  -- One row per account database. claim is the running reflection; it lapses 10 minutes after claimed_at.
  CREATE TABLE IF NOT EXISTS book_robo_reflection (
    id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
    claim UUID, claimed_at TIMESTAMPTZ, reflected_at TIMESTAMPTZ, language TEXT
  );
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

type MessageRow = {
  id: string; page: number; text: string; quiz: RoboMessage['quiz'] | null; commented: boolean; rating: number | null;
  meta: RoboMeta | null; dismissed: boolean;
};
// The latest rating wins. A rating taken back is stored as 0 and reads as no rating.
const messageColumns = `m.id::text AS id, m.page, m.body AS text, m.quiz, m.commented_at IS NOT NULL AS commented,
  (SELECT (e.detail->>'value')::int FROM book_robo_events e
   WHERE e.message_id = m.id AND e.type = 'rated' ORDER BY e.id DESC LIMIT 1) AS rating,
  m.meta, m.dismissed_at IS NOT NULL AS dismissed`;
const message = ({ id, page, text, quiz, commented, rating, meta }: MessageRow): RoboMessage => ({
  id, page, text, ...(quiz ? { quiz } : isRoboLesson(meta?.lesson) ? { lesson: meta.lesson } : {}), commented, ...(rating === 1 || rating === -1 ? { rating } : {}),
});
export function createPostgresBookBot(db: Pool, metadata: MetadataStore): BookBotStore {
  return {
    robo: {
      async latest({ folder, filename }, limit, before) {
        const { rows } = await db.query<MessageRow>(`
          SELECT ${messageColumns} FROM book_robo_messages m
          WHERE (folder, filename) = ($1, $2) AND ($3::bigint IS NULL OR m.id < $3) AND m.dismissed_at IS NULL
          ORDER BY m.id DESC LIMIT $4`, [folder, filename, before ?? null, limit]);
        return rows.map(message);
      },
      async recent({ folder, filename }, limit) {
        const { rows } = await db.query<MessageRow>(`
          SELECT ${messageColumns} FROM book_robo_messages m
          WHERE (folder, filename) = ($1, $2) ORDER BY m.id DESC LIMIT $3`, [folder, filename, limit]);
        return rows.map((row): RoboTurn => ({ ...message(row), meta: roboMeta(row.meta, !!row.quiz), dismissed: row.dismissed }));
      },
      async save({ folder, filename }, page, { text, quiz, meta }) {
        const { rows } = await db.query<MessageRow>(`
          INSERT INTO book_robo_messages AS m (folder, filename, page, body, quiz, meta) VALUES ($1, $2, $3, $4, $5, $6)
          RETURNING id::text AS id, page, body AS text, quiz, false AS commented, NULL::int AS rating, meta, false AS dismissed`,
        [folder, filename, page, text, quiz ?? null, JSON.stringify(meta ?? {})]);
        return message(rows[0]);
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
    feedback: createPostgresRoboFeedback(db),
    async source({ folder, filename }) {
      const book = await db.query('SELECT 1 FROM books WHERE (folder, filename) = ($1, $2)', [folder, filename]);
      if (!book.rowCount) return null;
      const outline = await (metadata.getBookOutline?.(folder, filename) ?? null);
      return { title: bookTitleFromFilename(filename), outline };
    },
    async clips({ folder, filename }) {
      const { rows } = await db.query<BookBotClip>(`
        SELECT b.id, b.page_index + 1 AS page, b.created_at::text AS "createdAt",
          CASE WHEN b.ocr_status = 'done' THEN b.ocr_text END AS ocr,
          b.comment, d.body AS "imageDescription"
        FROM bookmarks b LEFT JOIN book_bot_clip_descriptions d ON b.id = d.clip_id
        WHERE (b.folder, b.filename) = ($1, $2)
          AND NOT b.page_deleted
        ORDER BY b.page_index, b.created_at, b.id
      `, [folder, filename]);
      return rows;
    },
    async comments({ folder, filename }) {
      const { rows } = await db.query<{ id: string; body: string; created_at: Date; source: string | null }>(`
        SELECT id, body, created_at, source FROM book_comments
        WHERE (folder, filename) = ($1, $2) ORDER BY created_at, id
      `, [folder, filename]);
      return rows.map(({ id, body, created_at, source }) => ({ id, body, createdAt: created_at.toISOString(),
        ...(source === 'robo' ? { source: 'robo' as const } : {}) }));
    },
  };
}
