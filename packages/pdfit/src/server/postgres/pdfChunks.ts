import { recordPdfSource } from './pdfSources.js';
import { catalogRevision } from '../pdf-page-edit/localFile.js';
import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { PDF_CHUNK_SIZE, findPdfChunk, type PdfChunkRange, type PdfChunkState } from '../../common/protocol/pdfChunks.js';
import { isPdfPageInsertion, type PdfPageEditChange, type PdfPageEditOperation } from '../../common/protocol/pdf-page-edit/index.js';
import type { PageEditBook, PageEditSource } from '../pdf-page-edit/journal.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { pdfitBackgroundTasksEnabled } from '../tasks/backgroundTasks.js';
import { updatePdfPageEdit } from './pdfPageEdit.js';

// A range plan exists before any bytes are written. Only publish success
// after all files are verified. The saved source does not follow FK renames.
export const pdfChunkStatusSchema = `
  CREATE TABLE IF NOT EXISTS reader_pdf_chunk_status (
    folder text NOT NULL, filename text NOT NULL, development boolean NOT NULL,
    source jsonb NOT NULL, state text NOT NULL CHECK (state IN ('pending','ready','failed','unsupported')),
    job_id uuid NOT NULL DEFAULT gen_random_uuid(), physical_revision text, pages integer,
    PRIMARY KEY(folder,filename,development),
    FOREIGN KEY(folder,filename) REFERENCES books(folder,filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
`;

const snapshot = 'jsonb_build_array(b.folder,b.filename,b.size,b.modified_at,extract(epoch from b.registered_at))';
// Recheck old rejections on demand without invalidating ready files or in-flight jobs.
const unsupportedSnapshot = `${snapshot} || '["empty-acroform-v1"]'::jsonb`;
export type ChunkTicket = { book: PageEditBook; id: string };
type RequestResult = { state: PdfChunkState; ticket?: ChunkTicket; changed?: boolean };

// One ordered map per physical copy. A reader can never see half of a remap.
// Development and the owner use different volumes but share the book catalog.
export const pdfChunkSchema = `
  ${pdfChunkStatusSchema}
  CREATE TABLE IF NOT EXISTS reader_pdf_chunks (
    folder text NOT NULL, filename text NOT NULL, development boolean NOT NULL,
    stamp text NOT NULL, physical_revision text NOT NULL, ranges jsonb NOT NULL,
    alias text,
    PRIMARY KEY(folder,filename,development),
    FOREIGN KEY(folder,filename) REFERENCES books(folder,filename) ON UPDATE CASCADE ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS pdf_chunk_writeback (
    folder text NOT NULL, filename text NOT NULL, revision text NOT NULL,
    physical_revision text NOT NULL, operations jsonb NOT NULL, digest text,
    PRIMARY KEY(folder,filename),
    FOREIGN KEY(folder,filename) REFERENCES books(folder,filename) ON DELETE RESTRICT ON UPDATE RESTRICT
  );
  ALTER TABLE pdf_chunk_writeback ADD COLUMN IF NOT EXISTS source_identity text;
`;

export interface StoredChunk extends PdfChunkRange { fileKey: string }
export interface QueuedEdit { page: number; operation: PdfPageEditOperation; image?: string }
export interface Writeback extends PageEditBook {
  revision: string;
  physicalRevision: string;
  sourceIdentity?: string;
  operations: QueuedEdit[];
  pageCount: number;
  digest?: string;
}
const key = ({ folder, filename }: PageEditBook) => [folder, filename];
const fail = (): never => { throw new PdfPageEditError('conflict'); };
const stampOf = (source: PageEditSource) => Date.parse(source.modifiedAt) + '-' + source.size;
const newKey = () => randomBytes(16).toString('hex');

async function editedStatus(client: PoolClient, book: PageEditBook, physicalRevision: string, count: number) {
  await client.query(`DELETE FROM reader_pdf_chunk_status WHERE folder=$1 AND filename=$2 AND development`, key(book));
  await client.query(`INSERT INTO reader_pdf_chunk_status(folder,filename,development,source,state,physical_revision,pages)
    SELECT b.folder,b.filename,false,${snapshot},'ready',$3,$4 FROM books b WHERE b.folder=$1 AND b.filename=$2
    ON CONFLICT(folder,filename,development) DO UPDATE SET source=excluded.source,state='ready',
      job_id=excluded.job_id,physical_revision=excluded.physical_revision,pages=excluded.pages`,
    [...key(book), physicalRevision, count]);
}

function initialRanges(count: number) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 2147483647) fail();
  return Array.from({ length: Math.ceil(count / PDF_CHUNK_SIZE) }, (_, i) => ({
    id: i + 1, start: i * PDF_CHUNK_SIZE + 1, end: Math.min(count, (i + 1) * PDF_CHUNK_SIZE), fileKey: newKey(),
  }));
}

export function remapChunks(previous: StoredChunk[], change: PdfPageEditChange,
  files?: { length: number; fileKey: string }[]): StoredChunk[] {
  const touched = findPdfChunk(previous, change.page);
  const delta = isPdfPageInsertion(change.operation) ? 1 : change.operation === 'delete' ? -1 : 0;
  const length = touched.end - touched.start + 1 + delta;
  if (previous.at(-1)!.end + delta !== change.pageCount || change.pageCount < 1) fail();
  const replacements = files ?? (length ? [{ length, fileKey: newKey() }] : []);
  if (replacements.some(f => !Number.isSafeInteger(f.length) || f.length < 1 || !/^[a-f0-9]{32}$/.test(f.fileKey)) ||
    replacements.reduce((n, f) => n + f.length, 0) !== length) fail();
  const ranges = previous.slice(0, touched.id - 1);
  let start = touched.start;
  for (const file of replacements) {
    ranges.push({ id: ranges.length + 1, start, end: start + file.length - 1, fileKey: file.fileKey });
    start += file.length;
  }
  for (const chunk of previous.slice(touched.id)) {
    ranges.push({ ...chunk, id: ranges.length + 1, start: chunk.start + delta, end: chunk.end + delta });
  }
  if (new Set(ranges.map(r => r.fileKey)).size !== ranges.length) fail();
  return ranges;
}

// Preserve unaffected files for older journal saves recovered after an upgrade.
export async function remapLegacyChunks(client: PoolClient, book: PageEditBook, previous: PageEditSource,
  published: PageEditSource, change: PdfPageEditChange) {
  const { rows: [row] } = await client.query(`SELECT ranges FROM reader_pdf_chunks
    WHERE folder=$1 AND filename=$2 AND NOT development AND physical_revision=$3 AND stamp=$4 FOR UPDATE`,
    [...key(book), previous.revision, stampOf(previous)]);
  if (row) await client.query(`UPDATE reader_pdf_chunks SET stamp=$3, physical_revision=$4, ranges=$5, alias=NULL
    WHERE folder=$1 AND filename=$2 AND NOT development`,
    [...key(book), stampOf(published), published.revision, JSON.stringify(remapChunks(row.ranges, change))]);
}

export class ChunkCatalog {
  constructor(protected readonly pool: Pool) {}

  private async transaction<T>(work: (client: PoolClient) => Promise<T>) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  // One indexed batch, in caller order including duplicates. This path never
  // inspects a file, writes a row, schedules a task or expands the ranges JSON.
  async chunkStates(books: PageEditBook[], db: Pick<Pool, 'query'> = this.pool): Promise<PdfChunkState[]> {
    if (!books.length) return [];
    const { rows } = await db.query<{ state: PdfChunkState }>(`
      SELECT CASE
        WHEN s.state IS NULL OR p.folder IS NOT NULL OR ($3 AND w.folder IS NOT NULL) THEN 'missing'
        WHEN s.state='ready' AND (c.physical_revision IS DISTINCT FROM s.physical_revision
          OR c.stamp IS DISTINCT FROM n.stamp OR n.pages IS DISTINCT FROM s.pages OR s.pages IS NULL)
          THEN 'missing'
        ELSE s.state END AS state
      FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS q(folder,filename,ord)
      LEFT JOIN books b ON b.folder=q.folder AND b.filename=q.filename AND b.available AND b.size>0
      LEFT JOIN reader_pdf_chunk_status s ON s.folder=b.folder AND s.filename=b.filename
        AND s.development=$3 AND s.source=CASE WHEN s.state='unsupported' THEN ${unsupportedSnapshot} ELSE ${snapshot} END
      LEFT JOIN reader_pdf_chunks c ON c.folder=s.folder AND c.filename=s.filename AND c.development=$3
      LEFT JOIN reader_page_counts n ON n.folder=s.folder AND n.filename=s.filename
      LEFT JOIN pdf_page_edit_pending p ON p.folder=b.folder AND p.filename=b.filename
      LEFT JOIN pdf_chunk_writeback w ON w.folder=b.folder AND w.filename=b.filename
      ORDER BY q.ord`, [books.map(b => b.folder), books.map(b => b.filename), !pdfitBackgroundTasksEnabled()]);
    return rows.map(row => row.state);
  }

  async requestChunk(book: PageEditBook, repair: boolean): Promise<RequestResult> {
    return this.transaction(async client => {
      const args = [...key(book), !pdfitBackgroundTasksEnabled()];
      const locked = await client.query(`SELECT 1 FROM books WHERE folder=$1 AND filename=$2
        AND available AND size>0 AND modified_at<>'' FOR UPDATE`, key(book));
      if (!locked.rowCount) throw new PdfPageEditError('missing');
      const [state] = await this.chunkStates([book], client);
      if (!repair && (state === 'ready' || state === 'unsupported')) return { state };
      if (await this.hasWriteback(book, client)) return { state };
      if (state === 'pending') {
        const { rows: [row] } = await client.query(`SELECT job_id FROM reader_pdf_chunk_status
          WHERE folder=$1 AND filename=$2 AND development=$3`, args);
        return { state, ticket: { book, id: row.job_id } };
      }
      const { rows: [row] } = await client.query(`INSERT INTO reader_pdf_chunk_status
          (folder,filename,development,source,state)
        SELECT b.folder,b.filename,$3,${snapshot},'pending' FROM books b WHERE b.folder=$1 AND b.filename=$2
        ON CONFLICT(folder,filename,development) DO UPDATE SET source=excluded.source,
          state='pending',job_id=excluded.job_id,physical_revision=NULL,pages=NULL RETURNING job_id`, args);
      return { state: 'pending', ticket: { book, id: row.job_id }, changed: true };
    });
  }

  // Upgrade only previously planned books. A prior plan is not proof that
  // extraction ever finished. New status rows also serve as the restart queue.
  async pendingChunks(migrate: boolean): Promise<ChunkTicket[]> {
    const development = !pdfitBackgroundTasksEnabled();
    if (migrate) await this.pool.query(`INSERT INTO reader_pdf_chunk_status(folder,filename,development,source,state)
      SELECT b.folder,b.filename,$1,${snapshot},'pending'
      FROM reader_pdf_chunks c JOIN books b USING(folder,filename)
      WHERE c.development=$1 AND b.available AND b.size>0
        AND NOT EXISTS (SELECT FROM pdf_chunk_writeback w WHERE w.folder=b.folder AND w.filename=b.filename)
        AND NOT EXISTS (SELECT FROM reader_pdf_chunk_status s WHERE s.folder=b.folder AND s.filename=b.filename AND s.development=$1)
      ON CONFLICT DO NOTHING`, [development]);
    const { rows } = await this.pool.query(`SELECT s.folder,s.filename,s.job_id FROM reader_pdf_chunk_status s
      JOIN books b USING(folder,filename) WHERE b.available AND s.development=$1 AND s.state='pending'
        AND s.source=${snapshot}
        AND NOT EXISTS (SELECT FROM library_file_operations o WHERE o.destination_folder=b.folder AND o.destination_filename=b.filename)
        AND NOT EXISTS (SELECT FROM pdf_chunk_writeback w WHERE w.folder=b.folder AND w.filename=b.filename)`,
      [development]);
    return rows.map(({ folder, filename, job_id }) => ({ book: { folder, filename }, id: job_id }));
  }

  // A queued path can now belong to a replacement book. Require the original
  // request and the current catalog row to agree before touching the cache.
  async currentChunkTicket({ book, id }: ChunkTicket, stamp: string): Promise<boolean> {
    const [time, size] = stamp.split('-');
    const result = await this.pool.query(`SELECT 1 FROM reader_pdf_chunk_status s
      JOIN books b USING(folder,filename) WHERE b.folder=$1 AND b.filename=$2
        AND b.available AND s.development=$3 AND s.job_id=$4 AND s.state='pending'
        AND s.source=${snapshot} AND b.size=$5 AND b.modified_at=$6`,
      [...key(book), !pdfitBackgroundTasksEnabled(), id, size, new Date(Number(time)).toISOString()]);
    return result.rowCount === 1;
  }

  async settleChunk({ book, id }: ChunkTicket, state: 'ready' | 'failed' | 'unsupported',
    physicalRevision?: string, pages?: number): Promise<boolean> {
    const result = await this.pool.query(`UPDATE reader_pdf_chunk_status s
      SET state=$5,physical_revision=$6,pages=$7,
        source=CASE WHEN $5='unsupported' THEN ${unsupportedSnapshot} ELSE s.source END FROM books b
      WHERE b.folder=$1 AND b.filename=$2 AND b.available AND s.folder=b.folder AND s.filename=b.filename
        AND s.development=$3 AND s.job_id=$4 AND s.source=${snapshot} AND s.state='pending'`,
      [...key(book), !pdfitBackgroundTasksEnabled(), id, state, physicalRevision, pages]);
    return result.rowCount === 1;
  }

  async chunkPlan(book: PageEditBook, stamp: string, physicalRevision: string): Promise<StoredChunk[] | undefined> {
    const { rows: [row] } = await this.pool.query(`SELECT ranges FROM reader_pdf_chunks
      WHERE folder=$1 AND filename=$2 AND development=$3 AND stamp=$4 AND physical_revision=$5`,
      [...key(book), !pdfitBackgroundTasksEnabled(), stamp, physicalRevision]);
    return row?.ranges;
  }

  async ensureChunkPlan(book: PageEditBook, stamp: string, physicalRevision: string, pageCount: number,
    inspection: { revision: string; jobId: string; digest: string; identity: string }) {
    return this.transaction(async client => {
      const [time, size] = stamp.split('-');
      const scope = [...key(book), !pdfitBackgroundTasksEnabled()];
      const locked = await client.query(`SELECT 1 FROM books WHERE folder=$1 AND filename=$2 AND available
        AND size=$3 AND modified_at=$4 FOR UPDATE`, [...key(book), size, new Date(Number(time)).toISOString()]);
      if (!locked.rowCount || await this.hasWriteback(book, client)) fail();
      const { rows: [current] } = await client.query(`SELECT e.revision,n.pages
        FROM books b JOIN reader_pdf_chunk_status s USING(folder,filename)
        LEFT JOIN pdf_page_edit_versions e USING(folder,filename)
        LEFT JOIN reader_page_counts n ON n.folder=b.folder AND n.filename=b.filename AND n.stamp=$5
        WHERE b.folder=$1 AND b.filename=$2 AND s.development=$3 AND s.job_id=$4
          AND s.state='pending' AND s.source=${snapshot}
          AND NOT EXISTS (SELECT FROM pdf_page_edit_pending WHERE folder=$1 AND filename=$2)
        FOR UPDATE OF s`, [...scope, inspection.jobId, stamp]);
      if (!current || (current.revision ?? catalogRevision(Number(size), Number(time))) !== inspection.revision ||
          (current.pages != null && current.pages !== pageCount)) fail();
      await recordPdfSource(client, book, inspection.revision, inspection.digest, inspection.identity);
      const { rows: [row] } = await client.query(`SELECT ranges FROM reader_pdf_chunks WHERE folder=$1 AND filename=$2
        AND development=$3 AND stamp=$4 AND physical_revision=$5`, [...scope, stamp, physicalRevision]);
      const chunks: StoredChunk[] = row?.ranges?.at(-1)?.end === pageCount ? row.ranges : initialRanges(pageCount);
      await client.query(`INSERT INTO reader_page_counts(folder,filename,stamp,pages) VALUES ($1,$2,$3,$4)
        ON CONFLICT(folder,filename) DO UPDATE SET stamp=excluded.stamp,pages=excluded.pages`,
        [...key(book), stamp, pageCount]);
      if (chunks !== row?.ranges) await client.query(`INSERT INTO reader_pdf_chunks(folder,filename,development,stamp,physical_revision,ranges)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(folder,filename,development) DO UPDATE
        SET stamp=excluded.stamp,physical_revision=excluded.physical_revision,ranges=excluded.ranges,
          alias=CASE WHEN reader_pdf_chunks.stamp=excluded.stamp THEN reader_pdf_chunks.alias END`,
        [...scope, stamp, physicalRevision, JSON.stringify(chunks)]);
      return chunks;
    });
  }

  async hasWriteback(book: PageEditBook, db: Pick<Pool,'query'> = this.pool) {
    return !!(await db.query('SELECT 1 FROM pdf_chunk_writeback WHERE folder=$1 AND filename=$2', key(book))).rowCount;
  }

  async queuedBooks(): Promise<PageEditBook[]> {
    return (await this.pool.query('SELECT folder,filename FROM pdf_chunk_writeback')).rows;
  }

  async queuedEdit(book: PageEditBook): Promise<Writeback | undefined> {
    return (await this.pool.query(`SELECT w.folder,w.filename,w.revision,w.physical_revision AS "physicalRevision",
      w.source_identity AS "sourceIdentity", operations, digest, pages AS "pageCount" FROM pdf_chunk_writeback w JOIN reader_page_counts USING(folder,filename)
      WHERE w.folder=$1 AND w.filename=$2`, key(book))).rows[0];
  }

  async commitChunkEdit(book: PageEditBook, physical: PageEditSource, expected: string, originalFile: string,
    change: PdfPageEditChange, files: { fileKey: string; length: number }[], operation: QueuedEdit, host?: string, identity?: string) {
    return this.transaction(async client => {
      const ref = key(book);
      const { rows: [old] } = await client.query(`SELECT b.size,b.modified_at,e.revision, c.ranges,c.alias
        FROM books b JOIN reader_pdf_chunks c USING(folder,filename)
        LEFT JOIN pdf_page_edit_versions e USING(folder,filename)
        JOIN reader_pdf_chunk_status s ON s.folder=b.folder AND s.filename=b.filename
          AND NOT s.development AND s.state='ready' AND s.physical_revision=c.physical_revision AND s.source=${snapshot}
        WHERE b.folder=$1 AND b.filename=$2 AND NOT c.development AND c.physical_revision=$3 AND c.stamp=$4
          AND b.available AND NOT EXISTS(SELECT 1 FROM pdf_page_edit_pending p WHERE p.folder=$1 AND p.filename=$2)
        FOR UPDATE OF b,c`, [...ref, physical.revision, stampOf(physical)]);
      if (!old || Number(old.size) !== physical.size || Date.parse(old.modified_at) !== Date.parse(physical.modifiedAt) ||
        (old.revision && old.revision !== expected && old.alias !== expected) ||
        old.ranges[findPdfChunk(old.ranges, change.page).id - 1].fileKey !== originalFile) fail();
      const ranges = remapChunks(old.ranges, change, files);
      const revision = randomBytes(32).toString('hex');
      await updatePdfPageEdit(client, { ...book, size: physical.size, modified_at: physical.modifiedAt }, physical, change, host);
      await client.query(`UPDATE reader_pdf_chunks SET ranges=$3,alias=NULL WHERE folder=$1 AND filename=$2 AND NOT development`,
        [...ref, JSON.stringify(ranges)]);
      await client.query(`INSERT INTO pdf_page_edit_versions(folder,filename,revision) VALUES($1,$2,$3)
        ON CONFLICT(folder,filename) DO UPDATE SET revision=excluded.revision`, [...ref, revision]);
      await client.query(`INSERT INTO pdf_chunk_writeback AS w(folder,filename,revision,physical_revision,operations,source_identity)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(folder,filename) DO UPDATE SET
          revision=excluded.revision,operations=w.operations || excluded.operations,digest=NULL`,
        [...ref, revision, physical.revision, JSON.stringify([operation]), identity]);
      await editedStatus(client, book, physical.revision, change.pageCount);
      return revision;
    });
  }

  async publishing(job: Writeback, digest: string) {
    const update = await this.pool.query(`UPDATE pdf_chunk_writeback SET digest=$4
      WHERE folder=$1 AND filename=$2 AND revision=$3`, [...key(job), job.revision, digest]);
    if (!update.rowCount) fail();
  }

  async finishWriteback(job: Writeback, published: PageEditSource) {
    await this.transaction(async client => {
      const ref = key(job);
      const guard = await client.query(`DELETE FROM pdf_chunk_writeback
        WHERE folder=$1 AND filename=$2 AND revision=$3 AND digest IS NOT NULL RETURNING digest`, [...ref, job.revision]);
      if (!guard.rowCount) fail();
      const stamp = stampOf(published);
      // The books trigger drops search rows still pointing at the previous stamp.
      await client.query(`UPDATE book_page_ocr_search SET source_size=$3,source_modified_at=$4 WHERE folder=$1 AND filename=$2`,
        [...ref, published.size, published.modifiedAt]);
      await client.query('UPDATE books SET size=$3,modified_at=$4 WHERE folder=$1 AND filename=$2',
        [...ref, published.size, published.modifiedAt]);
      await client.query(`UPDATE reader_pdf_chunks SET stamp=$3, physical_revision=$4, alias=NULL
        WHERE folder=$1 AND filename=$2 AND NOT development`, [...ref, stamp, published.revision]);
      await client.query('UPDATE reader_page_counts SET stamp=$3,pages=$4 WHERE folder=$1 AND filename=$2',
        [...ref, stamp, job.pageCount]);
      await client.query('UPDATE reader_ocr_pages SET stamp=$3 WHERE folder=$1 AND filename=$2', [...ref, stamp]);
      await client.query(`UPDATE book_outlines SET source_size=$3,source_modified_at=$4 WHERE folder=$1 AND filename=$2`,
        [...ref, published.size, published.modifiedAt]);
      // Publishing bytes completes the same edit. The viewer token does not change.
      await recordPdfSource(client, job, job.revision, guard.rows[0].digest, published.identity);
      await editedStatus(client, job, published.revision, job.pageCount);
    });
  }
}
