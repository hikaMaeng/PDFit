import type { Pool } from 'pg';
import { inTransaction } from '../postgres/transaction.js';
import { pdfitBackgroundTasksEnabled } from '../tasks/backgroundTasks.js';
import { collectChunks, type CacheLocation } from './chunks.js';
import type { PageEditBook } from '../pdf-page-edit/journal.js';

export async function flushRetiredChunks(pool: Pool, cache: CacheLocation, busy: (book: PageEditBook) => boolean) {
  // Production and the development host share PostgreSQL but own different caches.
  const development = !pdfitBackgroundTasksEnabled();
  const flag = development ? 'dev_pending' : 'pending';
  const { rows } = await pool.query(`SELECT receipt,folder,filename,destination_folder,destination_filename
    FROM library_retired_paths r WHERE ${flag} AND NOT EXISTS (SELECT FROM library_file_operations o
      WHERE (r.folder,r.filename) IN ((o.source_folder,o.source_filename),(o.destination_folder,o.destination_filename)))
    ORDER BY attempted_at NULLS FIRST,receipt LIMIT 64`);
  for (const row of rows) {
    if (busy(row)) continue;
    try {
      await inTransaction(pool, async client => {
        const key = [row.folder,row.filename];
        await client.query('SELECT lock_book_clip_count($1,$2)',key);
        if (!(await client.query(`SELECT FROM library_retired_paths WHERE receipt=$1 AND ${flag}
          FOR UPDATE SKIP LOCKED`, [row.receipt])).rowCount) return;
        const { rowCount } = await client.query(`SELECT FROM books WHERE lower(folder)=lower($1) AND lower(filename)=lower($2)
          UNION ALL SELECT FROM pdf_page_edit_pending WHERE folder=$1 AND filename=$2
          UNION ALL SELECT FROM library_file_operations WHERE ($1,$2) IN
            ((source_folder,source_filename),(destination_folder,destination_filename))`, key);
        if (!rowCount) {
          const dest = row.destination_folder && { folder: row.destination_folder, filename: row.destination_filename };
          const plan = dest && (await client.query(`SELECT ranges FROM reader_pdf_chunks c
            JOIN reader_pdf_chunk_status s USING(folder,filename,development) JOIN books b USING(folder,filename)
            WHERE folder=$1 AND filename=$2 AND development=$3 AND b.available AND s.state='pending'
            AND NOT EXISTS (SELECT FROM pdf_chunk_writeback WHERE folder=$1 AND filename=$2)
            AND NOT EXISTS (SELECT FROM library_file_operations WHERE destination_folder=$1 AND destination_filename=$2)
            FOR SHARE OF b,s`, [dest.folder,dest.filename,development])).rows[0];
          if (busy(row) || (dest && busy(dest))) return;
          const result = await collectChunks(cache, row, true, plan && {
            book: dest, keys: plan.ranges.map((r: {fileKey:string}) => r.fileKey),
          });
          if (result.skipped) {
            await client.query('UPDATE library_retired_paths SET attempted_at=now() WHERE receipt=$1', [row.receipt]);
            return;
          }
        }
        await client.query(`UPDATE library_retired_paths SET ${flag}=false WHERE receipt=$1`, [row.receipt]);
      });
    } catch (error) {
      await pool.query('UPDATE library_retired_paths SET attempted_at=now() WHERE receipt=$1',[row.receipt]);
      console.warn('[pdf-chunks] Cache cleanup deferred', (error as NodeJS.ErrnoException).code);
    }
  }
}
