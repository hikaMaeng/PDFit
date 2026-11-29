import type { PoolClient } from 'pg';
import { isPdfPageInsertion, type PdfPageEditChange } from '../../common/protocol/pdf-page-edit/index.js';
import type { Annotation, AnnotationPoint } from '../../common/protocol/annotations/index.js';
import type { BookRecord } from '../../shared/index.js';
import { titleChoseong } from '../../shared/choseong.js';

async function rotatePageOverlays(client: PoolClient, book: BookRecord, documentId: string, { page, operation, rotationBasis }: PdfPageEditChange) {
  if (!rotationBasis || (operation !== 'left' && operation !== 'right')) return;
  const { width, height } = rotationBasis;
  const clockwise = operation === 'right';
  const validPoint = (value: AnnotationPoint) => value && Number.isFinite(value.x) && Number.isFinite(value.y);
  const point = ({ x, y }: AnnotationPoint): AnnotationPoint => clockwise ? { x: height - y, y: x } : { x: y, y: width - x };
  const rotate = (geometry: Annotation['geometry']): Annotation['geometry'] => {
    if ('points' in geometry) return Array.isArray(geometry.points) && geometry.points.every(validPoint)
      ? { points: geometry.points.map(point) } : geometry;
    if ('start' in geometry) return validPoint(geometry.start) && validPoint(geometry.end)
      ? { start: point(geometry.start), end: point(geometry.end) } : geometry;
    if (!validPoint(geometry) || !Number.isFinite(geometry.width) || !Number.isFinite(geometry.height)) return geometry;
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
  const annotations = await client.query<{ id: string; geometry: Annotation['geometry'] }>(
    'SELECT id, geometry FROM annotations WHERE document_id = $1 AND page_index = $2 FOR UPDATE', [documentId, pageIndex]);
  if (annotations.rows.length) {
    await client.query(`UPDATE annotations a SET geometry = moved.geometry
      FROM jsonb_to_recordset($1::jsonb) AS moved(id uuid, geometry jsonb) WHERE a.id = moved.id`,
    [JSON.stringify(annotations.rows.map(({ id, geometry }) => ({ id, geometry: rotate(geometry) })))]);
  }
}

export async function updatePdfPageEdit(client: PoolClient, book: BookRecord, change: PdfPageEditChange) {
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
    FROM books b
    WHERE (o.folder, o.filename) = ($1, $2) AND (b.folder, b.filename) = (o.folder, o.filename)
      AND (o.source_size, o.source_modified_at) IS NOT DISTINCT FROM (b.size, b.modified_at)
  `, [...key, size, modified_at, shift, firstShifted, deleted]);

  if (reordering) {
    if (deleting) {
      await client.query('DELETE FROM annotations WHERE document_id = $1 AND page_index = $2', [documentId, page - 1]);
      await client.query('UPDATE bookmarks SET page_deleted = true WHERE (folder, filename, page_index) = ($1, $2, $3)', [...key, page - 1]);
    }
    await client.query('UPDATE annotations SET page_index = page_index + $3 WHERE document_id = $1 AND page_index >= $2',
      [documentId, firstShifted - 1, shift]);
    await client.query(`UPDATE bookmarks SET page_index = page_index + $4 WHERE (folder, filename) = ($1, $2)
      AND page_index >= $3 AND NOT page_deleted`, [...key, firstShifted - 1, shift]);
    for (const table of ['reading_progress', 'viewer_state']) {
      await client.query(`UPDATE ${table} SET page = CASE WHEN page = $5::int THEN LEAST(page, $6::int)
        ELSE page + $4::int END ${table === 'viewer_state' ? ', scroll_top = 0' : ''}
        WHERE (folder, filename) = ($1, $2) AND (page >= $3::int OR page = $5::int)`,
      [...key, firstShifted, shift, deleted, pageCount]);
    }
    await client.query(`
      UPDATE book_comments c SET reference_pages = ARRAY(
        SELECT CASE WHEN ref >= $3::int THEN ref + $4::int ELSE ref END
        FROM unnest(c.reference_pages) AS ref WHERE ref IS DISTINCT FROM $5::int
      )
      WHERE (folder, filename) = ($1, $2) AND reference_pages IS NOT NULL
    `, [...key, firstShifted, shift, deleted]);
  }
  await rotatePageOverlays(client, book, documentId, change);

  await client.query(`
    INSERT INTO books (folder, filename, size, modified_at, title_choseong, registered_at)
    VALUES ($1, $2, $3, $4, $5, now())
    ON CONFLICT (folder, filename) DO UPDATE SET size = EXCLUDED.size, modified_at = EXCLUDED.modified_at
  `, [...key, size, modified_at, titleChoseong(filename)]);
}
