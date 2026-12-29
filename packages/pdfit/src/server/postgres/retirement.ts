import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './transaction.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { speechLineIds } from '../page-speech/audioCache.js';

// A receipt also fences delayed writers. Existing imports may legitimately
// have metadata before their first registration, so absence alone is ambiguous.
export const retirementSchema = `
  CREATE TABLE IF NOT EXISTS library_retired_paths (
    folder text NOT NULL, filename text NOT NULL, receipt uuid NOT NULL DEFAULT gen_random_uuid(),
    pending boolean NOT NULL DEFAULT true, dev_pending boolean NOT NULL DEFAULT true,
    destination_folder text, destination_filename text, attempted_at timestamptz,
    PRIMARY KEY(folder,filename)
  );
  CREATE INDEX IF NOT EXISTS library_pending_cleanup ON library_retired_paths(attempted_at NULLS FIRST,receipt) WHERE pending;
  CREATE INDEX IF NOT EXISTS library_dev_cleanup ON library_retired_paths(attempted_at NULLS FIRST,receipt) WHERE dev_pending;
`;

export async function checkBookWrite(client: PoolClient, folder: string, filename: string) {
  const key = [folder, filename];
  await client.query('SELECT lock_book_clip_count($1,$2)', key);
  const { rows: [row] } = await client.query(`SELECT available FROM books
    WHERE folder=$1 AND filename=$2 FOR SHARE`, key);
  if (row ? !row.available : (await client.query(
    'SELECT FROM library_retired_paths WHERE folder=$1 AND filename=$2', key)).rowCount) {
    throw new PdfPageEditError('conflict');
  }
}

export function bookWrite<T>(db: Pool, folder: string, filename: string, write: (client: PoolClient) => Promise<T>) {
  return inTransaction(db, async client => {
    await checkBookWrite(client, folder, filename);
    return write(client);
  });
}

export async function retirePath(client: PoolClient, folder: string, filename: string, destination?: { folder: string; filename: string }) {
  const args = [folder, filename];
  await client.query(`INSERT INTO library_retired_paths(folder,filename,destination_folder,destination_filename) VALUES($1,$2,$3,$4)
    ON CONFLICT(folder,filename) DO UPDATE SET receipt=excluded.receipt,pending=true,dev_pending=true,attempted_at=NULL,
      destination_folder=excluded.destination_folder,destination_filename=excluded.destination_filename`,
    [...args, destination?.folder ?? null, destination?.filename ?? null]);
  if (destination) return;
  // Preserve history without letting a later occupant inherit its visits or goals.
  for (const table of ['reading_sessions', 'reading_plans']) {
    await client.query(`UPDATE ${table} SET source='deleted:' || r.receipt FROM library_retired_paths r
      WHERE r.folder=$1 AND r.filename=$2 AND ${table}.folder=$1 AND ${table}.filename=$2 AND source=''`, args);
  }
  const { rows } = await client.query(`SELECT payload->'speech' AS speech, payload->'summary' AS summary
    FROM reader_ocr_pages WHERE folder=$1 AND filename=$2 AND (payload ? 'speech' OR payload ? 'summary')`, args);
  const ids = rows.flatMap(row => [...speechLineIds(row.speech), ...(row.summary?.lineIds ?? [])]);
  if (ids.length) await client.query(`WITH obsolete AS (DELETE FROM reader_audio WHERE line_id=ANY($1::text[]))
    INSERT INTO reader_audio_gc SELECT unnest($1::text[]) ON CONFLICT DO NOTHING`, [ids]);
}

export async function forgetBookstoreCache(client: PoolClient, names: string[]) {
  await client.query(`DELETE FROM bookstore_links l WHERE filename=ANY($1::text[])
    AND NOT EXISTS (SELECT FROM books b WHERE b.filename=l.filename AND b.size>0)
    AND NOT EXISTS (SELECT FROM library_file_operations o WHERE o.source_filename=l.filename)`, [names]);
}
