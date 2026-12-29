import { localCommentSchema } from './commentPosts.js';
import type { Pool } from 'pg';
import {
  BOOK_COMMENT_PAGE_SIZE, type BookComment, type BookCommentImage, type BookCommentImageType,
  type BookCommentQuiz, type BookCommentStore, type WriteBookCommentImage,
} from '../../common/protocol/book-comments/index.js';

export const bookCommentsSchema = `
  CREATE TABLE IF NOT EXISTS book_comments (
    id UUID PRIMARY KEY,
    folder TEXT NOT NULL,
    filename TEXT NOT NULL,
    body TEXT NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 10000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_book_comments_page ON book_comments (folder, filename, created_at DESC, id DESC);
  ALTER TABLE book_comments ADD COLUMN IF NOT EXISTS images JSONB NOT NULL DEFAULT '[]'::jsonb;
  ALTER TABLE book_comments ADD COLUMN IF NOT EXISTS reference_pages INTEGER[];
  ALTER TABLE book_comments ADD COLUMN IF NOT EXISTS quiz JSONB;
  ALTER TABLE book_comments ADD COLUMN IF NOT EXISTS source TEXT;
  ${localCommentSchema}

  DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = 'book-comment-images-v1') THEN
      ALTER TABLE book_comments DROP CONSTRAINT IF EXISTS book_comments_body_check;
      ALTER TABLE book_comments ADD CONSTRAINT book_comments_content_check
        CHECK (length(body) <= 10000 AND (length(btrim(body)) > 0 OR jsonb_array_length(images) > 0));
      INSERT INTO schema_migrations (id) VALUES ('book-comment-images-v1');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = 'book-file-relocation-v1') THEN
      ALTER TABLE book_page_ocr_search DROP CONSTRAINT book_page_ocr_search_folder_filename_fkey,
        ADD FOREIGN KEY (folder, filename) REFERENCES books (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE;
      ALTER TABLE book_outline_search DROP CONSTRAINT book_outline_search_folder_filename_fkey,
        ADD FOREIGN KEY (folder, filename) REFERENCES book_outlines (folder, filename) ON UPDATE CASCADE ON DELETE CASCADE;
      INSERT INTO schema_migrations (id) VALUES ('book-file-relocation-v1');
    END IF;
  END $$;
`;

type CommentRow = { discussion?: BookComment['discussion']; folder?: string; filename?: string; id: string; body: string; created_at: Date; updated_at: Date; images: BookCommentImage[] | null; reference_pages: number[] | null; quiz: BookCommentQuiz | null; source: string | null };
const commentColumns = `id, body, created_at, updated_at, reference_pages, quiz, source,
  (SELECT jsonb_agg(jsonb_build_object('id', image->>'id', 'name', image->>'name') ORDER BY position)
   FROM jsonb_array_elements(images) WITH ORDINALITY AS attachment(image, position)) AS images`;

function serializeImages(images: WriteBookCommentImage[] | undefined): string | null {
  return images ? JSON.stringify(images.map((image) => 'data' in image
    ? { id: image.id, name: image.name, mimeType: image.mimeType, base64: Buffer.from(image.data).toString('base64') }
    : image)) : null;
}

function fromRow(row?: CommentRow | null): BookComment | null {
  if (!row?.id) return null;
  return { ...(row.discussion && { discussion: row.discussion }), id: row.id, body: row.body, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
    ...(row.folder && row.filename ? { referenceBook: { folder: row.folder, filename: row.filename } } : {}),
    ...(row.images?.length ? { images: row.images } : {}),
    ...(row.reference_pages ? { referencePages: row.reference_pages } : {}),
    ...(row.quiz ? { quiz: row.quiz } : {}),
    ...(row.source === 'robo' ? { source: 'robo' as const } : {}) };
}

export function createPostgresBookComments(db: Pool, source: 'local' | 'free-drive' | 'library' = 'local'): BookCommentStore {
  const booksTable = source === 'local' ? 'books' : 'free_drive_book_details';
  const library = source === 'library';
  const commentsTable = library ? 'library_comments' : source === 'local' ? 'book_comments' : 'free_drive_book_comments';
  const columns = (library ? 'folder, filename, ' : '') + commentColumns;
  const scope = library ? "$1::text = '' AND $2::text = ''" : '(folder, filename) = ($1, $2)';
  // The owner list needs a badge, not the reply bodies. Both lookups use comment_id indexes.
  const discussion = `json_build_object(
    'visibility', COALESCE((SELECT visibility FROM ${commentsTable}_posts WHERE comment_id=item.id), 'off'),
    'count', (SELECT count(*) FROM ${commentsTable}_replies WHERE comment_id=item.id)
  ) AS discussion`;
  const byId = `${scope} AND id = $3`;
  return {
    async readBookComment({ folder, filename }, id) {
      const { rows: [row] } = await db.query<CommentRow>(`SELECT ${columns}, ${discussion}
        FROM ${commentsTable} item WHERE ${byId}`, [folder, filename, id]);
      return fromRow(row);
    },
    async listBookCommentCounts(books) {
      const { rows } = await db.query<{ total: number }>(`
        SELECT (SELECT COUNT(*)::int FROM ${commentsTable} c
          WHERE (c.folder, c.filename) = (book.folder, book.filename)) AS total
        FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS book(folder, filename, position)
        ORDER BY book.position
      `, [books.map((book) => book.folder), books.map((book) => book.filename)]);
      return rows.map((row) => row.total);
    },
    async listBookCommentPages({ folder, filename }) {
      const { rows } = await db.query<{ page: number }>(`
        SELECT DISTINCT pages.page
        FROM ${commentsTable} CROSS JOIN LATERAL unnest(reference_pages) AS pages(page)
        WHERE (folder, filename) = ($1, $2) AND pages.page > 0
        ORDER BY pages.page
      `, [folder, filename]);
      return rows.map(({ page }) => page);
    },
    async listBookComments({ folder, filename }, page, referencePage) {
      const filter = `${scope} AND ($5::int IS NULL OR reference_pages @> ARRAY[$5::int])`;
      const result = await db.query<CommentRow & { total: number; page: number }>(`
        WITH tally AS (
          SELECT COUNT(*)::int AS total FROM ${commentsTable} WHERE ${filter}
        ), position AS (
          SELECT total, LEAST(GREATEST(1, (total - 1) / $4::int + 1), $3::bigint)::int AS page FROM tally
        )
        SELECT position.*, item.*, ${discussion} FROM position
        LEFT JOIN LATERAL (
          SELECT ${columns} FROM ${commentsTable} WHERE ${filter}
          ORDER BY created_at DESC, id DESC
          OFFSET ((position.page - 1)::bigint * $4::int) LIMIT $4::int
        ) item ON true
        ORDER BY item.created_at DESC, item.id DESC
      `, [folder, filename, page, BOOK_COMMENT_PAGE_SIZE, referencePage ?? null]);
      const row = result.rows[0];
      const comments = result.rows.map(fromRow).filter((comment) => comment !== null);
      return { page: row.page, total: row.total, comments };
    },
    async createBookComment({ folder, filename }, { id, body, images, referencePages, quiz, roboId, referenceBook }) {
      const insert = `
        INSERT INTO ${commentsTable} AS current (id, folder, filename, body, images, reference_pages, quiz, source)
        SELECT $3, folder, filename, $4, COALESCE($5::jsonb, '[]'::jsonb), $6::int[], $7::jsonb, $8
        ${library ? `FROM (VALUES ($1::text, $2::text)) AS ref(folder, filename)
          WHERE $1 IS NULL OR EXISTS (SELECT 1 FROM books WHERE folder=$1 AND filename=$2 AND available)`
          : `FROM ${booksTable} WHERE (folder, filename) = ($1, $2)`}
        ON CONFLICT (id) DO UPDATE SET body = current.body
          WHERE (current.folder, current.filename) IS NOT DISTINCT FROM (EXCLUDED.folder, EXCLUDED.filename)
        RETURNING ${columns}`;
      const values = [library ? referenceBook?.folder ?? null : folder, library ? referenceBook?.filename ?? null : filename, id, body, serializeImages(images), referencePages ?? null,
        quiz ? JSON.stringify(quiz) : null, roboId ? 'robo' : null];
      // Robot history belongs to local books. The mark stays when the comment is later deleted.
      // The 'commented' reaction is written with the mark; its key makes a repeated request count once.
      const result = roboId && source === 'local' ? await db.query<CommentRow>(`
        WITH saved AS (${insert}), marked AS (
          UPDATE book_robo_messages SET commented_at = COALESCE(commented_at, clock_timestamp())
          WHERE (folder, filename, id) = ($1, $2, $9::bigint) AND EXISTS (SELECT 1 FROM saved)
        ), logged AS (
          INSERT INTO book_robo_events (event_key, folder, filename, message_id, type, detail)
          SELECT 'comment:' || saved.id::text, m.folder, m.filename, m.id, 'commented', jsonb_build_object('comment', saved.id::text)
          FROM saved JOIN book_robo_messages m ON (m.folder, m.filename, m.id) = ($1, $2, $9::bigint)
          ON CONFLICT (event_key) DO NOTHING
        )
        SELECT * FROM saved
      `, [...values, roboId]) : await db.query<CommentRow>(insert, values);
      return fromRow(result.rows[0]);
    },
    async updateBookComment({ folder, filename }, { id, body, images, referencePages, quiz, referenceBook }, expectedUpdatedAt) {
      const result = await db.query<CommentRow>(`
        UPDATE ${commentsTable} SET body = $4, updated_at = NOW(),
          ${library ? `folder = CASE WHEN $10 THEN $11::text ELSE folder END,
          filename = CASE WHEN $10 THEN $12::text ELSE filename END,` : ''}
          reference_pages = COALESCE($6::int[], reference_pages),
          quiz = CASE WHEN $8::boolean THEN $9::jsonb ELSE quiz END,
          images = CASE WHEN $5::jsonb IS NULL THEN images ELSE COALESCE((
            SELECT jsonb_agg(COALESCE(stored.image, incoming.image) ORDER BY incoming.position)
            FROM jsonb_array_elements($5::jsonb) WITH ORDINALITY AS incoming(image, position)
            LEFT JOIN jsonb_array_elements(images) AS stored(image)
              ON NOT (incoming.image ? 'base64') AND stored.image->>'id' = incoming.image->>'id'
          ), '[]'::jsonb) END
        WHERE ${byId}
          ${library ? `AND ($11::text IS NULL OR EXISTS (SELECT 1 FROM books WHERE folder=$11 AND filename=$12 AND available))` : ''}
          -- A kept quiz must not lose its question.
          AND ($8::boolean OR quiz IS NULL OR length(btrim($4)) > 0)
          AND ($7::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = $7::timestamptz)
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements($5::jsonb) AS incoming(image)
            WHERE NOT (incoming.image ? 'base64') AND NOT EXISTS (
              SELECT 1 FROM jsonb_array_elements(images) AS stored(image)
              WHERE stored.image->>'id' = incoming.image->>'id'
            )
          )
        RETURNING ${columns}
      `, [folder, filename, id, body, serializeImages(images), referencePages ?? null, expectedUpdatedAt ?? null,
        quiz !== undefined, quiz ? JSON.stringify(quiz) : null,
        ...(library ? [referenceBook !== undefined, referenceBook?.folder ?? null, referenceBook?.filename ?? null] : [])]);
      return fromRow(result.rows[0]);
    },
    async deleteBookComment({ folder, filename }, id, expectedUpdatedAt) {
      const result = await db.query(`DELETE FROM ${commentsTable} WHERE ${byId}
        AND ($4::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = $4::timestamptz)`, [folder, filename, id, expectedUpdatedAt ?? null]);
      return result.rowCount === 1;
    },
    async readBookCommentImage({ folder, filename }, id, imageId) {
      const { rows: [image] } = await db.query<{ mimeType: BookCommentImageType; base64: string }>(`
        SELECT image->>'mimeType' AS "mimeType", image->>'base64' AS base64
        FROM ${commentsTable} CROSS JOIN LATERAL jsonb_array_elements(images) AS attachment(image)
        WHERE ${byId} AND image->>'id' = $4
      `, [folder, filename, id, imageId]);
      return image ? { mimeType: image.mimeType, data: Buffer.from(image.base64, 'base64') } : null;
    },
  };
}
