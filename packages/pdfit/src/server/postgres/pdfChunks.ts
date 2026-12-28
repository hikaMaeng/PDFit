import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { PDF_CHUNK_SIZE, findPdfChunk, type PdfChunkRange } from '../../common/protocol/pdfChunks.js';
import { isPdfPageInsertion, type PdfPageEditChange, type PdfPageEditOperation } from '../../common/protocol/pdf-page-edit/index.js';
import type { PageEditBook, PageEditSource } from '../pdf-page-edit/journal.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { pdfitBackgroundTasksEnabled } from '../tasks/backgroundTasks.js';
import { updatePdfPageEdit } from './pdfPageEdit.js';

// One ordered map per physical copy. A reader can never see half of a remap.
// Development and the owner use different volumes but share the book catalog.
export const pdfChunkSchema = `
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

  async chunkPlan(book: PageEditBook, stamp: string, physicalRevision: string): Promise<StoredChunk[] | undefined> {
    const { rows: [row] } = await this.pool.query(`SELECT ranges FROM reader_pdf_chunks
      WHERE folder=$1 AND filename=$2 AND development=$3 AND stamp=$4 AND physical_revision=$5`,
      [...key(book), !pdfitBackgroundTasksEnabled(), stamp, physicalRevision]);
    return row?.ranges;
  }

  async ensureChunkPlan(book: PageEditBook, stamp: string, physicalRevision: string, pageCount: number) {
    return this.transaction(async client => {
      const [time, size] = stamp.split('-');
      const scope = [...key(book), !pdfitBackgroundTasksEnabled()];
      const locked = await client.query(`SELECT 1 FROM books WHERE folder=$1 AND filename=$2 AND available
        AND size=$3 AND modified_at=$4 FOR UPDATE`, [...key(book), size, new Date(Number(time)).toISOString()]);
      if (!locked.rowCount || await this.hasWriteback(book, client)) fail();
      const { rows: [row] } = await client.query(`SELECT ranges FROM reader_pdf_chunks WHERE folder=$1 AND filename=$2
        AND development=$3 AND stamp=$4 AND physical_revision=$5`, [...scope, stamp, physicalRevision]);
      const chunks: StoredChunk[] = row?.ranges?.at(-1)?.end === pageCount ? row.ranges : initialRanges(pageCount);
      await client.query(`INSERT INTO reader_page_counts(folder,filename,stamp,pages) VALUES ($1,$2,$3,$4)
        ON CONFLICT(folder,filename) DO UPDATE SET stamp=excluded.stamp,pages=excluded.pages`,
        [...key(book), stamp, pageCount]);
      if (chunks !== row?.ranges) await client.query(`INSERT INTO reader_pdf_chunks(folder,filename,development,stamp,physical_revision,ranges)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(folder,filename,development) DO UPDATE
        SET stamp=excluded.stamp,physical_revision=excluded.physical_revision,ranges=excluded.ranges,alias=NULL`,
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
        WHERE folder=$1 AND filename=$2 AND revision=$3 AND digest IS NOT NULL`, [...ref, job.revision]);
      if (!guard.rowCount) fail();
      const stamp = stampOf(published);
      // The books trigger drops search rows still pointing at the previous stamp.
      await client.query(`UPDATE book_page_ocr_search SET source_size=$3,source_modified_at=$4 WHERE folder=$1 AND filename=$2`,
        [...ref, published.size, published.modifiedAt]);
      await client.query('UPDATE books SET size=$3,modified_at=$4 WHERE folder=$1 AND filename=$2',
        [...ref, published.size, published.modifiedAt]);
      await client.query(`UPDATE reader_pdf_chunks SET stamp=$3, physical_revision=$4, alias=$5
        WHERE folder=$1 AND filename=$2 AND NOT development`, [...ref, stamp, published.revision, job.revision]);
      await client.query('UPDATE reader_page_counts SET stamp=$3,pages=$4 WHERE folder=$1 AND filename=$2',
        [...ref, stamp, job.pageCount]);
      await client.query('UPDATE reader_ocr_pages SET stamp=$3 WHERE folder=$1 AND filename=$2', [...ref, stamp]);
      await client.query(`UPDATE book_outlines SET source_size=$3,source_modified_at=$4 WHERE folder=$1 AND filename=$2`,
        [...ref, published.size, published.modifiedAt]);
      await client.query('UPDATE pdf_page_edit_versions SET revision=$3 WHERE folder=$1 AND filename=$2',
        [...ref, published.revision]);
    });
  }
}
