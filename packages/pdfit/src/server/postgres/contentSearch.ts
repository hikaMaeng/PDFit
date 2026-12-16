import type { Pool, PoolClient } from 'pg';
import type { BookSearchScope, ContentSearchResult, ContentSearchScope, SearchBook } from '../../common/protocol/search/index.js';
import { CONTROL_MARKERS } from '../book-bot/answerText.js';

// Keep the same text-search expression in the GIN definitions and the query.
// See docs/content-search.md#indexes for the tokenizer and migration contract.
const vector = (column: string) => `to_tsvector('pg_catalog.simple', normalize(${column}, NFC))`;

// Exclude old auto-generated placeholder sequences for scanned PDFs.
export const LEGACY_PLACEHOLDER_OUTLINE = `
  o.is_manually_edited IS FALSE
  AND CASE WHEN jsonb_typeof(o.entries) = 'array' THEN jsonb_array_length(o.entries) > 0 ELSE FALSE END
  AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(o.entries) = 'array' THEN o.entries ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS outline_item(entry, ordinal)
    WHERE entry->>'title' IS DISTINCT FROM ordinal::text OR entry->>'depth' IS DISTINCT FROM '0'
  )`;

export const contentSearchSchema = `
  CREATE TABLE IF NOT EXISTS book_outline_search (
    folder TEXT NOT NULL,
    filename TEXT NOT NULL,
    entry_key TEXT NOT NULL,
    page INTEGER,
    title TEXT NOT NULL,
    terms TSVECTOR GENERATED ALWAYS AS (${vector('title')}) STORED,
    PRIMARY KEY (folder, filename, entry_key),
    FOREIGN KEY (folder, filename) REFERENCES book_outlines (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  CREATE OR REPLACE FUNCTION sync_book_outline_search() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    DELETE FROM book_outline_search WHERE folder = NEW.folder AND filename = NEW.filename;
    INSERT INTO book_outline_search (folder, filename, entry_key, page, title)
    SELECT NEW.folder, NEW.filename, entry.key, entry.page, entry.title
    FROM jsonb_to_recordset(NEW.entries) AS entry(key TEXT, page INTEGER, title TEXT)
    WHERE btrim(entry.title) <> '';
    RETURN NEW;
  END $$;
  CREATE OR REPLACE TRIGGER book_outline_search_sync AFTER INSERT OR UPDATE OF entries ON book_outlines
    FOR EACH ROW EXECUTE FUNCTION sync_book_outline_search();
  WITH migration AS (
    INSERT INTO schema_migrations (id) VALUES ('content-search-outline-v1')
    ON CONFLICT DO NOTHING RETURNING id
  )
  INSERT INTO book_outline_search (folder, filename, entry_key, page, title)
  SELECT o.folder, o.filename, entry.key, entry.page, entry.title
  FROM migration CROSS JOIN book_outlines o
  CROSS JOIN LATERAL jsonb_to_recordset(o.entries) AS entry(key TEXT, page INTEGER, title TEXT)
  WHERE btrim(entry.title) <> ''
  ON CONFLICT DO NOTHING;
  CREATE INDEX IF NOT EXISTS idx_outline_search_terms ON book_outline_search USING GIN (terms);

  CREATE TABLE IF NOT EXISTS book_page_ocr_search (
    folder TEXT NOT NULL,
    filename TEXT NOT NULL,
    page_index INTEGER NOT NULL CHECK (page_index >= 0),
    source_size BIGINT NOT NULL,
    source_modified_at TEXT NOT NULL,
    body TEXT NOT NULL,
    terms TSVECTOR GENERATED ALWAYS AS (${vector('body')}) STORED,
    PRIMARY KEY (folder, filename, page_index),
    FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = 'content-search-relocate-v1') THEN
      ALTER TABLE book_outline_search DROP CONSTRAINT book_outline_search_folder_filename_fkey,
        ADD FOREIGN KEY (folder, filename) REFERENCES book_outlines (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE;
      ALTER TABLE book_page_ocr_search DROP CONSTRAINT book_page_ocr_search_folder_filename_fkey,
        ADD FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE;
      INSERT INTO schema_migrations (id) VALUES ('content-search-relocate-v1');
    END IF;
  END $$;
  CREATE INDEX IF NOT EXISTS idx_page_ocr_search_terms ON book_page_ocr_search USING GIN (terms);
  ALTER TABLE book_page_ocr_search ADD COLUMN IF NOT EXISTS embedding_body TEXT;
  -- Old NULL embedding bodies mean the original text is unknown. New rows can
  -- point at body when the two strings are exactly equal, including whitespace.
  ALTER TABLE book_page_ocr_search ADD COLUMN IF NOT EXISTS body_is_full BOOLEAN NOT NULL DEFAULT FALSE;
  CREATE INDEX IF NOT EXISTS ocr_page_cover ON book_page_ocr_search(folder, filename, page_index)
    INCLUDE (source_size, source_modified_at);
  CREATE STATISTICS IF NOT EXISTS ocr_page_source_stats (dependencies)
    ON folder, filename, source_size, source_modified_at FROM book_page_ocr_search;
  DO $$
  BEGIN
    INSERT INTO schema_migrations (id) VALUES ('ocr-page-source-stats-v1') ON CONFLICT DO NOTHING;
    IF FOUND THEN
      ANALYZE book_page_ocr_search (folder, filename, source_size, source_modified_at);
    END IF;
  END $$;
  CREATE OR REPLACE FUNCTION clear_stale_page_ocr_search() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    DELETE FROM book_page_ocr_search WHERE (folder, filename) = (NEW.folder, NEW.filename)
      AND (source_size, source_modified_at) IS DISTINCT FROM (NEW.size, NEW.modified_at);
    RETURN NEW;
  END $$;
  CREATE OR REPLACE TRIGGER page_ocr_search_invalidate AFTER UPDATE OF size, modified_at ON books
    FOR EACH ROW WHEN ((OLD.size, OLD.modified_at) IS DISTINCT FROM (NEW.size, NEW.modified_at))
    EXECUTE FUNCTION clear_stale_page_ocr_search();

  CREATE INDEX IF NOT EXISTS idx_clip_ocr_search_terms ON bookmarks USING GIN (${vector('ocr_text')})
    WHERE ocr_status = 'done' AND ocr_text IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_clip_memo_search_terms ON bookmarks USING GIN (${vector('comment')})
    WHERE comment IS NOT NULL;
`;

function clipSource(column: 'ocr_text' | 'comment', predicate: string) {
  return {
    id: 'c.id::text', page: 'c.page_index + 1', body: `c.${column}`, terms: vector(`c.${column}`),
    from: 'bookmarks c JOIN (SELECT * FROM books WHERE available) b USING (folder, filename)', predicate: `NOT c.page_deleted AND (${predicate})`,
  };
}

const sources = {
  outline: {
    id: 's.entry_key', page: 's.page', body: 's.title', terms: 's.terms',
    from: 'book_outline_search s JOIN book_outlines o USING (folder, filename) JOIN (SELECT * FROM books WHERE available) b USING (folder, filename)',
    predicate: `o.source_size = b.size AND o.source_modified_at = b.modified_at AND NOT (${LEGACY_PLACEHOLDER_OUTLINE})`,
  },
  'page-ocr': {
    id: 's.page_index::text', page: 's.page_index + 1', body: 's.body', terms: 's.terms',
    from: 'book_page_ocr_search s JOIN (SELECT * FROM books WHERE available) b USING (folder, filename)',
    predicate: 's.source_size = b.size AND s.source_modified_at = b.modified_at',
  },
  'clip-ocr': clipSource('ocr_text', "c.ocr_status = 'done' AND c.ocr_text IS NOT NULL"),
  'clip-memo': clipSource('comment', 'c.comment IS NOT NULL'),
  'book-comment': {
    id: 'c.id::text', page: 'NULL::int', body: 'c.body', terms: vector('c.body'),
    from: 'book_comments c JOIN (SELECT * FROM books WHERE available) b USING (folder, filename)', predicate: "c.body <> ''",
  },
};

const searchQuery = "plainto_tsquery('pg_catalog.simple', normalize($1::text, NFC))";
const snippet = `left(ts_headline('pg_catalog.simple', normalize(body, NFC), q,
  'StartSel="", StopSel="", MaxFragments=1, MinWords=8, MaxWords=24'), 400)`;

export function searchLibraryContent(db: Pool, scope: ContentSearchScope, query: string, limit?: number): Promise<ContentSearchResult> {
  return searchText(db, scope, query, limit);
}

// See docs/content-search.md#search-in-the-viewer for book identity and result units.
export function searchBookContent(db: Pool, book: SearchBook, scope: BookSearchScope, query: string, limit = 100): Promise<ContentSearchResult> {
  return scope === 'bot-session' ? searchBotSessions(db, book, query, limit) : searchText(db, scope, query, limit, book);
}

async function searchText(db: Pool, scope: keyof typeof sources, query: string, limit = 100, book?: SearchBook): Promise<ContentSearchResult> {
  const { id, page, body, terms, from, predicate } = sources[scope];
  // Global OCR searches can match thousands of pages from the same book.
  // Check pending edits once per book before joining with the GIN candidates.
  const globalOcr = !book && scope === 'page-ocr';
  const visible = `NOT EXISTS (SELECT 1 FROM pdf_page_edit_pending e WHERE (e.folder, e.filename) = (b.folder, b.filename))`;
  const eligible = globalOcr ? `eligible AS MATERIALIZED (
    SELECT folder, filename, size, modified_at FROM books b WHERE b.available AND ${visible}
  ),` : '';
  const candidates = globalOcr ? 'book_page_ocr_search s JOIN eligible b USING (folder, filename)' : from;
  const editFilter = globalOcr ? '' : `AND ${visible}`;
  const bookFilter = book ? 'AND (b.folder, b.filename) = ($3, $4)' : '';
  const result = await db.query(`
    WITH ${eligible} matches AS MATERIALIZED (
      SELECT ${id} AS id, b.folder, b.filename, ${page} AS page, ${body} AS body, q,
        ts_rank(${terms}, q, 32) AS rank
      FROM ${candidates} CROSS JOIN ${searchQuery} AS q
      WHERE ${predicate} AND ${terms} @@ q ${bookFilter} ${editFilter}
      ORDER BY rank DESC, b.folder, b.filename, page NULLS LAST, id
      LIMIT $2
    )
    SELECT id, folder, filename, page, ${snippet} AS snippet
    FROM matches ORDER BY rank DESC, folder, filename, page NULLS LAST, id
  `, book ? [query, limit + 1, book.folder, book.filename] : [query, limit + 1]);
  return { hits: result.rows.slice(0, limit), hasMore: result.rows.length > limit };
}

async function searchBotSessions(db: Pool, book: SearchBook, query: string, limit: number): Promise<ContentSearchResult> {
  const { rows } = await db.query(`
    WITH matches AS MATERIALIZED (
      SELECT s.id::text AS id, s.folder, s.filename, s.title, s.created_at, best.body, best.rank, q
      FROM book_bot_sessions s CROSS JOIN ${searchQuery} AS q
      CROSS JOIN LATERAL (
        SELECT body, ts_rank(terms, q, 32) AS rank
        FROM (
          SELECT s.title AS body, 0 AS position, 0 AS field
          UNION ALL
          SELECT part.body, turn.position, part.field
          FROM jsonb_array_elements(s.turns) WITH ORDINALITY AS turn(item, position)
          CROSS JOIN LATERAL (VALUES
            (1, item->>'question'),
            (2, CASE WHEN NOT EXISTS (
              SELECT 1 FROM unnest($5::text[]) AS marker WHERE strpos(lower(item->>'answer'), marker) > 0
            ) THEN item->>'answer' END)
          ) AS part(field, body)
        ) AS texts CROSS JOIN ${vector('body')} AS terms
        WHERE terms @@ q
        ORDER BY rank DESC, position, field
        LIMIT 1
      ) AS best
      WHERE (s.folder, s.filename) = ($3, $4)
      ORDER BY best.rank DESC, s.created_at DESC, s.id::text DESC
      LIMIT $2
    )
    SELECT id, folder, filename, NULL::int AS page, title, ${snippet} AS snippet
    FROM matches ORDER BY rank DESC, created_at DESC, id DESC
  `, [query, limit + 1, book.folder, book.filename, CONTROL_MARKERS]);
  return { hits: rows.slice(0, limit), hasMore: rows.length > limit };
}

function parsePageSourceStamp(stamp: string) {
  const [mtime, size] = stamp.split('-');
  const modifiedAt = new Date(Number(mtime));
  return size && Number.isFinite(modifiedAt.getTime()) ? { size, modifiedAt: modifiedAt.toISOString() } : null;
}

export async function listPageOcrSearchIndexes(
  db: Pool, folder: string, filename: string, stamp: string, pageIndex?: number,
): Promise<number[]> {
  const source = parsePageSourceStamp(stamp);
  if (!source) return [];
  const params = [folder, filename, source.size, source.modifiedAt];
  const pageFilter = pageIndex === undefined ? '' : 'AND page_index = $5';
  const { rows } = await db.query<{ page_index: number }>(`
    SELECT page_index FROM book_page_ocr_search
    WHERE folder = $1 AND filename = $2 AND source_size = $3 AND source_modified_at = $4
      ${pageFilter}
    ORDER BY page_index
  `, pageIndex === undefined ? params : [...params, pageIndex]);
  return rows.map((row) => row.page_index);
}

export async function readPageOcrSearchText(
  db: Pool, folder: string, filename: string, stamp: string, pageIndex: number,
): Promise<string | null> {
  const source = parsePageSourceStamp(stamp);
  if (!source || pageIndex > 2_147_483_647) return null;
  const { rows } = await db.query<{ text: string }>(`
    SELECT COALESCE(embedding_body, body) AS text FROM book_page_ocr_search
    WHERE folder = $1 AND filename = $2 AND source_size = $3 AND source_modified_at = $4 AND page_index = $5
  `, [folder, filename, source.size, source.modifiedAt, pageIndex]);
  return rows[0]?.text ?? null;
}

export async function removePageOcrSearchText(db: Pool | PoolClient, folder: string, filename: string, stamp: string, pageIndex: number) {
  const source = parsePageSourceStamp(stamp);
  if (!source || pageIndex > 2_147_483_647) return;
  await db.query(`
    DELETE FROM book_page_ocr_search
    WHERE folder = $1 AND filename = $2 AND source_size = $3 AND source_modified_at = $4 AND page_index = $5
  `, [folder, filename, source.size, source.modifiedAt, pageIndex]);
}

export async function savePageOcrSearchText(
  db: Pool | PoolClient, folder: string, filename: string, stamp: string, pageIndex: number, text: string,
): Promise<void> {
  const source = parsePageSourceStamp(stamp);
  const full = text.replaceAll('\u0000', '\uFFFD');
  const body = text.trim().slice(0, 64_000).replaceAll('\u0000', '');
  if (!source) return;
  await db.query(`
    INSERT INTO book_page_ocr_search AS ocr (folder, filename, page_index, source_size, source_modified_at, body, embedding_body, body_is_full)
    SELECT b.folder, b.filename, $5, b.size, b.modified_at, $6, $7, $8 FROM books b
    WHERE b.folder = $1 AND b.filename = $2 AND b.size = $3 AND b.modified_at = $4
      AND NOT EXISTS (SELECT 1 FROM pdf_page_edit_pending e WHERE (e.folder, e.filename) = (b.folder, b.filename))
    FOR SHARE OF b
    ON CONFLICT (folder, filename, page_index) DO UPDATE SET body = EXCLUDED.body,
      source_size = EXCLUDED.source_size, source_modified_at = EXCLUDED.source_modified_at, embedding_body = EXCLUDED.embedding_body,
      body_is_full = EXCLUDED.body_is_full
    WHERE (ocr.body, ocr.source_size, ocr.source_modified_at, ocr.embedding_body, ocr.body_is_full)
      IS DISTINCT FROM (EXCLUDED.body, EXCLUDED.source_size, EXCLUDED.source_modified_at, EXCLUDED.embedding_body, EXCLUDED.body_is_full)
  `, [folder, filename, source.size, source.modifiedAt, pageIndex, body, full === body ? null : full, full === body]);
}
