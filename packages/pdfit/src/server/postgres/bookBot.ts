import type { Pool } from 'pg';
import type { RoboMessage } from '../../common/protocol/book-bot/robo.js';
import type { MetadataStore } from '../../shared/index.js';
import { bookTitleFromFilename } from '../services/tagSuggestion.js';
import type { BookBotClip, BookBotPage, BookBotStore } from '../book-bot/types.js';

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
      const { rows } = await db.query<{ id: string; body: string; created_at: Date }>(`
        SELECT id, body, created_at FROM book_comments
        WHERE (folder, filename) = ($1, $2) ORDER BY created_at, id
      `, [folder, filename]);
      return rows.map(({ id, body, created_at }) => ({ id, body, createdAt: created_at.toISOString() }));
    },
  };
}
