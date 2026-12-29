import { retirePath, forgetBookstoreCache } from './retirement.js';
import type { PoolClient } from 'pg';

// Dependent tables with ON DELETE CASCADE follow books. Calendar history and
// deletion receipts intentionally outlive the PDF. Annotations use its encoded URL.
export async function purgeLibraryRecords(client: PoolClient, folder: string, filename?: string) {
  const predicate = filename === undefined
    ? "(folder = $1 OR starts_with(folder, $1 || '/'))"
    : '(folder, filename) = ($1, $2)';
  const args = filename === undefined ? [folder] : [folder, filename];
  const books = filename === undefined
    ? (await client.query(`SELECT folder,filename FROM books WHERE ${predicate} ORDER BY folder,filename`, args)).rows
    : [{ folder, filename }];
  for (const ref of books) {
    await client.query('SELECT lock_book_clip_count($1, $2)', [ref.folder,ref.filename]);
    await client.query('SELECT FROM books WHERE folder=$1 AND filename=$2 FOR UPDATE', [ref.folder,ref.filename]);
    await retirePath(client, ref.folder, ref.filename);
  }
  const prefix = '/api/folders/' + encodeURIComponent(folder);
  for (const table of ['annotations', 'sticker_placements']) {
    if (filename === undefined) {
      await client.query(`DELETE FROM ${table} WHERE starts_with(document_id,$1) OR starts_with(document_id,$2)`,
        [prefix + '/files/', prefix + '%2F']);
    } else {
      await client.query(`DELETE FROM ${table} WHERE document_id=$1`, [prefix + '/files/' + encodeURIComponent(filename)]);
    }
  }
  await client.query(`DELETE FROM books WHERE ${predicate}`, args);
  await forgetBookstoreCache(client, books.map(book => book.filename));
  await client.query(`
    WITH removed AS (DELETE FROM bookmarks WHERE ${predicate} RETURNING id, image_path),
    receipts AS (INSERT INTO deleted_bookmark_operations(id) SELECT id FROM removed ON CONFLICT DO NOTHING)
    INSERT INTO pdf_page_edit_clip_gc(image_path) SELECT image_path FROM removed ON CONFLICT DO NOTHING
  `, args);
  for (const table of ['reading_progress', 'book_tags', 'viewer_state', 'book_outlines', 'book_favorites']) {
    await client.query(`DELETE FROM ${table} WHERE ${predicate}`, args);
  }
  if (filename === undefined) {
    await client.query("DELETE FROM folders WHERE name = $1 OR starts_with(name, $1 || '/')", args);
  }
}
