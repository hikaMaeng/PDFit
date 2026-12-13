import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import type { StudyBatch } from '../../common/protocol/study-comic/batch.js';
import { parseBookOutlineEntries } from '../../common/protocol/outlines/index.js';
import { buildOutlineFromSavedOcr } from '../book-bot/outlineOcr.js';
import type { BookBotPage, BookBotStore } from '../book-bot/types.js';
import { linkBatchOutline } from './outlineLinks.js';

// Only the owner CLI can rebuild an automatic outline, and only before the first
// production job. The preview hash covers both the saved and proposed outlines.
export async function rebuildBatchOutline(pool: Pool, id: string, position: number, confirmation?: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    const batch = (await client.query<{ body: StudyBatch }>(
      'SELECT body FROM study_comic_batch WHERE singleton FOR UPDATE')).rows[0]?.body;
    const book = batch?.books[position - 1];
    if (!Number.isSafeInteger(position) || !batch || batch.id !== id || (confirmation && batch.status !== 'paused') ||
      !book || book.stage !== 'comic' || !book.total || book.done !== book.total || !book.startedAt ||
      !book.sections?.length || book.sections.some(s => s.state !== 'pending' || s.jobId || s.startedAt)) {
      throw new Error('Expected an untouched book with complete OCR. Pause before applying.');
    }
    const key = [book.folder, book.filename];
    const source = (await client.query(`
      SELECT o.entries, o.source_size, o.source_modified_at, o.updated_at FROM book_outlines o
      JOIN books b USING(folder, filename)
      WHERE o.folder=$1 AND o.filename=$2 AND b.available AND o.is_manually_edited IS FALSE
        AND o.source_size=b.size AND o.source_modified_at=b.modified_at AND o.updated_at >= to_timestamp($3/1000.0)
        AND NOT EXISTS (SELECT 1 FROM study_comics WHERE folder=$1 AND filename=$2)
        AND NOT EXISTS (SELECT 1 FROM study_comicai_jobs WHERE folder=$1 AND filename=$2)
        AND NOT EXISTS (SELECT 1 FROM study_comic_jobs WHERE folder=$1 AND filename=$2)
      FOR UPDATE OF b, o`, [...key, book.startedAt])).rows[0];
    if (!source?.entries?.length) throw new Error('Only new, unedited outlines without comics are eligible.');
    const pages = (await client.query<BookBotPage>(`
      SELECT page_index + 1 AS page, COALESCE(embedding_body, body) AS text FROM book_page_ocr_search
      WHERE folder=$1 AND filename=$2 AND source_size=$3 AND source_modified_at=$4 ORDER BY page_index
      FOR SHARE`, [...key, source.source_size, source.source_modified_at])).rows;
    const total = book.total;
    if (pages.length !== total || pages.some((p, i) => p.page !== i + 1)) throw new Error('Incomplete OCR index.');
    const original = parseBookOutlineEntries(source.entries);
    const repaired = original?.some(entry => entry.page === null) ? linkBatchOutline(original, pages, total) : null;
    const reader: Pick<BookBotStore, 'pages'> = {
      async pages(_book, ranges) {
        return ranges.flatMap(({ first, last }) => pages.slice(first - 1, last ?? total));
      },
    };
    const result = repaired?.every((entry, index) =>
      entry.page !== null && entry.page <= total && entry.page >= (repaired[index - 1]?.page ?? 0))
      ? { entries: repaired, source: 'saved_ocr' }
      : await buildOutlineFromSavedOcr(book, book.filename.replace(/\.pdf$/i,''), total, reader as BookBotStore);
    const entries = parseBookOutlineEntries(result.entries);
    if (!entries?.length || entries.some(e => !e.page || e.page > total)) throw new Error('Incomplete replacement.');
    const hash = createHash('sha256').update(JSON.stringify([id, position, key, source, entries])).digest('hex');
    if (confirmation) {
      if (hash !== confirmation) throw new Error('Preview changed.');
      await client.query('UPDATE book_outlines SET entries=$3::jsonb, updated_at=now() WHERE folder=$1 AND filename=$2',
        [...key, JSON.stringify(entries)]);
      book.stage = 'outline';
      delete book.sections;
      delete book.outlinedAt;
      batch.updatedAt = Date.now();
      await client.query('UPDATE study_comic_batch SET body=$1::jsonb WHERE singleton', [JSON.stringify(batch)]);
    }
    await client.query('COMMIT');
    return { position, hash, applied: !!confirmation, source: result.source, before: source.entries.length, entries };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
