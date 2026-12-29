import type { Pool } from 'pg';
import type { TaggedBookRecord } from '../../shared/index.js';
import { bookClipCountFromRow } from './bookClipCounts.js';

export async function listFavoriteKeys(db: Pool): Promise<Array<{ folder: string; filename: string }>> {
  // `books`와 조인해 DB에 없는 책은 세지 않는다. 파일 시스템은 보지 않는다(파일 점검 때 purge가 정리한다).
  const result = await db.query(`
      SELECT f.folder, f.filename
      FROM book_favorites f
      JOIN books b ON b.folder = f.folder AND b.filename = f.filename AND b.available
      ORDER BY f.created_at DESC, f.folder, f.filename
    `);
  return result.rows.map((row) => ({ folder: String(row.folder), filename: String(row.filename) }));
}

export async function listFavoriteBooks(db: Pool): Promise<TaggedBookRecord[]> {
  const result = await db.query(`
      SELECT b.folder, b.filename, b.size, b.modified_at, b.clip_count, b.clip_count_revision, f.created_at,
        COALESCE(array_agg(t.name ORDER BY t.name) FILTER (WHERE t.name IS NOT NULL), '{}') AS tags
      FROM book_favorites f
      JOIN books b ON b.folder = f.folder AND b.filename = f.filename AND b.available
      LEFT JOIN book_tags bt ON bt.folder = b.folder AND bt.filename = b.filename
      LEFT JOIN tags t ON t.id = bt.tag_id
      GROUP BY b.folder, b.filename, b.size, b.modified_at, f.created_at
      ORDER BY f.created_at DESC, b.folder, b.filename
    `);
  return result.rows.map((row) => ({
    folder: String(row.folder), filename: String(row.filename), size: Number(row.size),
    modified_at: String(row.modified_at), tags: (row.tags as string[]).map(String), ...bookClipCountFromRow(row),
  }));
}

export async function setFavorite(db: Pool, folder: string, filename: string, favorite: boolean): Promise<boolean> {
  if (!favorite) {
    await db.query('DELETE FROM book_favorites WHERE folder = $1 AND filename = $2', [folder, filename]);
    return false;
  }
  // `books`에 있는 책만 켠다. 이미 켜져 있으면 처음 표시한 시각을 그대로 둔다.
  const result = await db.query(`
      INSERT INTO book_favorites (folder, filename)
      SELECT folder, filename FROM books WHERE folder = $1 AND filename = $2 AND available FOR SHARE
      ON CONFLICT (folder, filename) DO NOTHING
    `, [folder, filename]);
  if ((result.rowCount ?? 0) > 0) return true;
  const existing = await db.query('SELECT 1 FROM book_favorites WHERE folder = $1 AND filename = $2', [folder, filename]);
  return existing.rows.length > 0;
}
