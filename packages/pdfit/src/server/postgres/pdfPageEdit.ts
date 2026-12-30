import type { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { isPdfPageInsertion, mapEditedPage, type PdfPageEditChange } from '../../common/protocol/pdf-page-edit/index.js';
import { BOOK_INDEX_MAX_PAGE, parseBookIndex, type BookIndexPageMap } from '../../common/protocol/book-index/index.js';
import type { Annotation, AnnotationPoint } from '../../common/protocol/annotations/index.js';
import type { BookRecord } from '../../shared/index.js';
import { titleChoseong } from '../../shared/choseong.js';
import type { PageEditSource } from '../pdf-page-edit/journal.js';
import { moveMarkdownPageLinks } from '../pdf-page-edit/markdownLinks.js';
import { remapPageTranslations } from './pageTranslation.js';

function moveIndexedPages(current: BookIndexPageMap, change: PdfPageEditChange, invalidateReplacement = false): BookIndexPageMap {
  const updated: BookIndexPageMap = [];
  for (let i = 0; i < current.length; i++) {
    const [start, offset] = current[i];
    const end = current[i + 1]?.[0] ?? BOOK_INDEX_MAX_PAGE + 1;
    const cuts = offset === null ? [start] : [start, change.page - offset, change.page + 1 - offset];
    for (const printed of [...new Set(cuts)].filter((cut) => cut >= start && cut < end)) {
      const target = offset === null || (invalidateReplacement && change.operation === 'replace' && printed + offset === change.page)
        ? null : mapEditedPage(printed + offset, change);
      const nextOffset = target === null ? null : target - printed;
      if (updated.at(-1)?.[1] !== nextOffset) updated.push([printed, nextOffset]);
    }
  }
  return updated;
}

async function moveStoredLinks(client: PoolClient, book: BookRecord, change: PdfPageEditChange, viewerHost?: string) {
  const path = `/viewer/${encodeURIComponent(book.folder)}/${encodeURIComponent(book.filename)}`;
  for (const table of ['book_comments', 'library_comments']) {
    const comments = await client.query<{ id: string; body: string }>(
      `SELECT id, body FROM ${table} WHERE strpos(body, $1) > 0 ORDER BY id FOR UPDATE`, [path]);
    for (const { id, body } of comments.rows) {
      const updated = await moveMarkdownPageLinks(body, book, change, viewerHost);
      if (updated !== body) await client.query(`UPDATE ${table} SET body = $2 WHERE id = $1`, [id, updated]);
    }
  }
}

/** Page references in the conversations saved by the removed chat bot. */
type SavedBotTurn = { answer: string; pageMap?: BookIndexPageMap; addedPages?: Array<{ page: number }> };

async function moveBotReferences(client: PoolClient, book: BookRecord, change: PdfPageEditChange, viewerHost?: string) {
  const key = [book.folder, book.filename];
  const path = `/viewer/${encodeURIComponent(book.folder)}/${encodeURIComponent(book.filename)}`;
  const sessions = await client.query<{ id: string; folder: string; filename: string; turns: SavedBotTurn[] }>(`
    SELECT id, folder, filename, turns FROM book_bot_sessions
    WHERE (folder, filename) = ($1, $2) OR strpos(turns::text, $3) > 0 ORDER BY id FOR UPDATE`, [...key, path]);
  const reset = change.operation === 'replace' || change.operation === 'delete';
  for (const { id, folder, filename, turns } of sessions.rows) {
    const sameBook = folder === book.folder && filename === book.filename;
    const updated = await Promise.all(turns.map(async (turn) => ({ ...turn,
      answer: await moveMarkdownPageLinks(turn.answer, book, change, viewerHost),
      ...(sameBook && {
        pageMap: moveIndexedPages(turn.pageMap ?? [[1, 0]], change, true),
        addedPages: turn.addedPages?.flatMap((entry) => {
          const page = mapEditedPage(entry.page, change);
          return page === null || (reset && entry.page === change.page) ? [] : [{ ...entry, page }];
        }),
      }),
    })));
    if (JSON.stringify(updated) !== JSON.stringify(turns)) {
      await client.query('UPDATE book_bot_sessions SET turns = $2, history_summary = NULL WHERE id = $1', [id, JSON.stringify(updated)]);
    }
  }
}

async function rotatePageOverlays(client: PoolClient, book: BookRecord, documentId: string, { page, operation, rotationBasis }: PdfPageEditChange) {
  if (!rotationBasis || (operation !== 'left' && operation !== 'right')) return;
  const { width, height } = rotationBasis;
  const clockwise = operation === 'right';
  const validPoint = (value: AnnotationPoint) => value && Number.isFinite(value.x) && Number.isFinite(value.y);
  const point = ({ x, y }: AnnotationPoint): AnnotationPoint => clockwise ? { x: height - y, y: x } : { x: y, y: width - x };
  const rotate = (geometry: Annotation['geometry']): Annotation['geometry'] => {
    if ('margin' in geometry && geometry.margin) return geometry;
    if ('points' in geometry) return Array.isArray(geometry.points) && geometry.points.every(validPoint)
      ? { points: geometry.points.map(point) } : geometry;
    if ('start' in geometry) return validPoint(geometry.start) && validPoint(geometry.end)
      ? { start: point(geometry.start), end: point(geometry.end) } : geometry;
    if (!validPoint(geometry) || !Number.isFinite(geometry.width) || !Number.isFinite(geometry.height)) return geometry;
    if ('stickerId' in geometry) {
      const center = point({ x: geometry.x + geometry.width / 2, y: geometry.y + geometry.height / 2 });
      return { ...geometry, angle: (geometry.angle + (clockwise ? 90 : -90)) % 360,
        x: center.x - geometry.width / 2, y: center.y - geometry.height / 2 };
    }
    const corner = point(clockwise ? { x: geometry.x, y: geometry.y + geometry.height }
      : { x: geometry.x + geometry.width, y: geometry.y });
    return { ...geometry, ...corner, width: geometry.height, height: geometry.width };
  };
  const pageIndex = page - 1;
  await client.query(`UPDATE bookmarks SET
    x = CASE WHEN $4::boolean THEN $6 - y - height ELSE y END,
    y = CASE WHEN $4::boolean THEN x ELSE $5 - x - width END,
    width = height, height = width
    WHERE (folder, filename, page_index) = ($1, $2, $3) AND NOT page_deleted`,
  [book.folder, book.filename, pageIndex, clockwise, width, height]);
  const stickers = await client.query<{ id: string; geometry: Annotation['geometry'] }>(
    'SELECT id, geometry FROM sticker_placements WHERE document_id=$1 AND page_index=$2 FOR UPDATE', [documentId, pageIndex]);
  if (stickers.rows.length) {
    await client.query(`UPDATE sticker_placements s SET geometry = moved.geometry
      FROM jsonb_to_recordset($1::jsonb) AS moved(id text, geometry jsonb) WHERE s.id = moved.id`,
    [JSON.stringify(stickers.rows.map(({ id, geometry }) => ({ id, geometry: rotate(geometry) })))]);
  }
  const annotations = await client.query<{ id: string; geometry: Annotation['geometry'] }>(
    'SELECT id, geometry FROM annotations WHERE document_id = $1 AND page_index = $2 FOR UPDATE', [documentId, pageIndex]);
  if (annotations.rows.length) {
    await client.query(`UPDATE annotations a SET geometry = moved.geometry
      FROM jsonb_to_recordset($1::jsonb) AS moved(id uuid, geometry jsonb) WHERE a.id = moved.id`,
    [JSON.stringify(annotations.rows.map(({ id, geometry }) => ({ id, geometry: rotate(geometry) })))]);
  }
}

export async function updatePdfPageEdit(client: PoolClient, book: BookRecord, previous: PageEditSource, change: PdfPageEditChange, viewerHost?: string) {
  const { page, pageCount, operation } = change;
  const { folder, filename, size, modified_at } = book;
  const key = [folder, filename];
  const documentId = `/api/folders/${encodeURIComponent(folder)}/files/${encodeURIComponent(filename)}`;
  await client.query('SELECT lock_book_clip_count($1, $2)', key);
  const deleting = operation === 'delete';
  const reordering = deleting || isPdfPageInsertion(operation);
  const shift = deleting ? -1 : reordering ? 1 : 0;
  const firstShifted = operation === 'insert-before' ? page : page + 1;
  const deleted = deleting ? page : null;
  const reset = deleting || operation === 'replace' ? page - 1 : null;
  // Revoke remote scans in the same transaction as the page remap.
  await client.query('DELETE FROM reader_ocr_runs WHERE folder=$1 AND filename=$2', key);
  await remapPageTranslations(client, book, reset === null ? null : page, firstShifted, shift);
  // Carry forward the outline that matched the original file.
  await client.query(`
    UPDATE book_outlines o
    SET source_size = $3, source_modified_at = $4,
        entries = CASE WHEN $5::int = 0 THEN o.entries ELSE COALESCE((
          SELECT jsonb_agg(
            CASE WHEN (entry->>'page')::int = $7::int THEN jsonb_set(entry, '{page}', 'null')
                 WHEN (entry->>'page')::int >= $6::int THEN jsonb_set(entry, '{page}', to_jsonb((entry->>'page')::int + $5::int))
                 ELSE entry END ORDER BY position)
          FROM jsonb_array_elements(o.entries) WITH ORDINALITY AS outline(entry, position)
        ), '[]'::jsonb) END
    WHERE (o.folder, o.filename, o.source_size, o.source_modified_at) = ($1, $2, $8, $9)
  `, [...key, size, modified_at, shift, firstShifted, deleted, previous.size, previous.modifiedAt]);

  if (reset !== null) {
    await client.query('DELETE FROM sticker_placements WHERE document_id = $1 AND page_index = $2', [documentId, reset]);
    await client.query('DELETE FROM annotations WHERE document_id = $1 AND page_index = $2', [documentId, reset]);
    await client.query(`
      WITH removed AS (
        DELETE FROM bookmarks WHERE (folder, filename, page_index) = ($1, $2, $3) AND NOT page_deleted
        RETURNING image_path
      )
      INSERT INTO pdf_page_edit_clip_gc(image_path) SELECT image_path FROM removed ON CONFLICT DO NOTHING
    `, [...key, reset]);
  }

  const stamp = (ms: string, bytes: number) => Date.parse(ms) + '-' + bytes;
  const nextStamp = stamp(modified_at, size);
  await client.query(`
    DELETE FROM reader_ocr_pages WHERE (folder,filename)=($1,$2)
      AND (stamp<>$3 OR page_index=$4::int OR page_index<0 OR page_index>=$5)
  `, [...key, stamp(previous.modifiedAt, previous.size), reset, pageCount - shift]);
  if (reordering) {
    // A DELETE RETURNING CTE can feed the INSERT before adjacent keys have been freed.
    // Park shifted rows at negative indices, including index zero, inside this transaction.
    await client.query(`
      UPDATE reader_ocr_pages SET page_index = -1 - page_index
      WHERE (folder,filename)=($1,$2) AND page_index >= $3
    `, [...key, firstShifted - 1]);
    await client.query(`
      UPDATE reader_ocr_pages SET stamp=$3,
        page_index=CASE WHEN page_index<0 THEN -1 - page_index + $4::int ELSE page_index END,
        payload=payload || jsonb_build_object('pageCount',$5::int,'pageIndex',
          CASE WHEN page_index<0 THEN -1 - page_index + $4::int ELSE page_index END)
      WHERE (folder,filename)=($1,$2)
    `, [...key, nextStamp, shift, pageCount]);
  } else {
    // Rotation and replacement leave surviving OCR text and page numbers unchanged.
    await client.query('UPDATE reader_ocr_pages SET stamp=$3 WHERE (folder,filename)=($1,$2)', [...key, nextStamp]);
  }

  const ocrParams = [...key, previous.size, previous.modifiedAt, reset];
  await client.query(`
    DELETE FROM book_page_ocr_search WHERE (folder, filename) = ($1, $2)
      AND ((source_size, source_modified_at) IS DISTINCT FROM ($3::bigint, $4::text) OR page_index = $5::int)
  `, ocrParams);
  if (reordering) {
    // Vacate the old keys before assigning new ones. Adjacent OCR rows can exchange keys.
    await client.query(`
      CREATE TEMP TABLE pdf_page_edit_ocr ON COMMIT DROP AS
      SELECT folder, filename, page_index, body, embedding_body, body_is_full FROM book_page_ocr_search WITH NO DATA
    `);
    await client.query(`
      WITH moved AS (
        DELETE FROM book_page_ocr_search WHERE (folder, filename) = ($1, $2) AND page_index >= $3
        RETURNING folder, filename, page_index, body, embedding_body, body_is_full
      ) INSERT INTO pdf_page_edit_ocr SELECT * FROM moved
    `, [...key, firstShifted - 1]);
    await client.query(`
      INSERT INTO book_page_ocr_search(folder, filename, page_index, source_size, source_modified_at, body, embedding_body, body_is_full)
      SELECT folder, filename, page_index + $1::int, $2, $3, body, embedding_body, body_is_full FROM pdf_page_edit_ocr
    `, [shift, size, modified_at]);
  }
  await client.query(`
    UPDATE book_page_ocr_search SET source_size = $3, source_modified_at = $4
      WHERE (folder, filename) = ($1, $2) AND (source_size, source_modified_at) IS DISTINCT FROM ($3, $4)
  `, [...key, size, modified_at]);

  if (reordering) {
    await client.query('UPDATE sticker_placements SET page_index = page_index + $3 WHERE document_id = $1 AND page_index >= $2',
      [documentId, firstShifted - 1, shift]);
    await client.query('UPDATE annotations SET page_index = page_index + $3 WHERE document_id = $1 AND page_index >= $2',
      [documentId, firstShifted - 1, shift]);
    await client.query(`UPDATE bookmarks SET page_index = page_index + $4 WHERE (folder, filename) = ($1, $2)
      AND page_index >= $3 AND NOT page_deleted`, [...key, firstShifted - 1, shift]);
    // Favorites may shift even when the last read page is before the edit.
    await client.query(`UPDATE viewer_state SET favorite_pages = ARRAY(
      SELECT CASE WHEN p >= $3::int THEN p + $4::int ELSE p END
      FROM unnest(favorite_pages) AS p WHERE p IS DISTINCT FROM $5::int
    ), favorite_page_colors = COALESCE((
      SELECT jsonb_object_agg(CASE WHEN p >= $3::int THEN p + $4::int ELSE p END, favorite_page_colors -> p::text)
      FROM unnest(favorite_pages) AS p WHERE p IS DISTINCT FROM $5::int AND favorite_page_colors ? p::text
    ), '{}'::jsonb)
    WHERE (folder, filename) = ($1, $2) AND cardinality(favorite_pages) > 0`,
    [...key, firstShifted, shift, deleted]);
    for (const table of ['reading_progress', 'viewer_state']) {
      await client.query(`UPDATE ${table} SET page = CASE WHEN page = $5::int THEN LEAST(page, $6::int)
        ELSE page + $4::int END ${table === 'viewer_state' ? ', scroll_top = 0' : ''}
        WHERE (folder, filename) = ($1, $2) AND (page >= $3::int OR page = $5::int)`,
      [...key, firstShifted, shift, deleted, pageCount]);
    }
    for (const table of ['book_comments', 'library_comments']) await client.query(`
      UPDATE ${table} c SET reference_pages = ARRAY(
        SELECT CASE WHEN ref >= $3::int THEN ref + $4::int ELSE ref END
        FROM unnest(c.reference_pages) AS ref WHERE ref IS DISTINCT FROM $5::int
      )
      WHERE (folder, filename) = ($1, $2) AND reference_pages IS NOT NULL
    `, [...key, firstShifted, shift, deleted]);
    const stored = await client.query('SELECT payload FROM book_indexes WHERE (folder, filename) = ($1, $2) FOR UPDATE', key);
    const index = parseBookIndex(stored.rows[0]?.payload);
    if (index) await client.query('UPDATE book_indexes SET payload = $3, revision = $4 WHERE (folder, filename) = ($1, $2)',
      [...key, JSON.stringify({ ...index, pageMap: moveIndexedPages(index.pageMap ?? [[1, index.firstPdfPage - 1]], change) }), randomUUID()]);
    await moveStoredLinks(client, book, change, viewerHost);
  }
  if (reordering || operation === 'replace') await moveBotReferences(client, book, change, viewerHost);
  await rotatePageOverlays(client, book, documentId, change);

  await client.query(`
    INSERT INTO books (folder, filename, size, modified_at, title_choseong, registered_at)
    VALUES ($1, $2, $3, $4, $5, now())
    ON CONFLICT (folder, filename) DO UPDATE SET size = EXCLUDED.size, modified_at = EXCLUDED.modified_at
  `, [...key, size, modified_at, titleChoseong(filename)]);
  await client.query(`INSERT INTO reader_page_counts(folder,filename,stamp,pages) VALUES($1,$2,$3,$4)
    ON CONFLICT(folder,filename) DO UPDATE SET stamp=excluded.stamp,pages=excluded.pages`,
    [...key, stamp(modified_at, size), pageCount]);
}
