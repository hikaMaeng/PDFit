import { flushRetiredChunks } from '../library-cleanup/queue.js';
import type { CacheLocation } from '../library-cleanup/chunks.js';
import { OcrRuns } from './ocrRuns.js';
import { pdfSourceSchema } from './pdfSources.js';
import { ChunkCatalog, pdfChunkSchema } from './pdfChunks.js';
import { CalendarStore, calendarSchema } from '../calendar/store.js';
import type { Pool } from 'pg';
import type { PageEditBook } from '../pdf-page-edit/journal.js';
import { catalogRevision } from '../pdf-page-edit/localFile.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import type { CachedPageOcrRecord } from '../ocr/ocrService.js';
import type { OcrDocument } from '../ocr/ocrScan.js';
import { speechLineIds } from '../page-speech/audioCache.js';
import { pdfitBackgroundTasksEnabled } from '../tasks/backgroundTasks.js';
import { thumbnailSourceStamp } from '../thumbnails/thumbnailStore.js';
import { removePageOcrSearchText, savePageOcrSearchText } from './contentSearch.js';
import type { CoverOverrideRecord } from '../covers/coverOverrideStore.js';

// One database per account. Null payloads fence deleted data against a late
// importer. Book moves and deletes cascade with the metadata transaction.
export const readerSchema = `
  ${calendarSchema}
  ${pdfChunkSchema}
  ${pdfSourceSchema}
  CREATE TABLE IF NOT EXISTS reader_page_counts (
    folder text NOT NULL, filename text NOT NULL, stamp text NOT NULL, pages integer NOT NULL,
    PRIMARY KEY(folder,filename),
    FOREIGN KEY(folder,filename) REFERENCES books(folder,filename) ON DELETE CASCADE ON UPDATE CASCADE
  );
  CREATE TABLE IF NOT EXISTS reader_ocr_pages (
    folder text NOT NULL, filename text NOT NULL, page_index integer NOT NULL,
    stamp text NOT NULL, payload jsonb,
    PRIMARY KEY(folder,filename,page_index),
    FOREIGN KEY(folder,filename) REFERENCES books(folder,filename) ON DELETE CASCADE ON UPDATE CASCADE
  );
  CREATE INDEX IF NOT EXISTS reader_blank_pages ON reader_ocr_pages(folder, filename, stamp, page_index)
    WHERE payload->>'source' = 'blank';
  CREATE INDEX IF NOT EXISTS reader_speech_pages ON reader_ocr_pages(folder, filename, stamp, page_index)
    WHERE jsonb_typeof(payload->'speech'->'sentences') = 'array';
  CREATE TABLE IF NOT EXISTS reader_bookstore_contents (
    folder text NOT NULL, filename text NOT NULL, lookup_key text NOT NULL,
    payload jsonb, checked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(folder,filename),
    FOREIGN KEY(folder,filename) REFERENCES books(folder,filename) ON DELETE CASCADE ON UPDATE CASCADE
  );
  CREATE TABLE IF NOT EXISTS reader_covers (
    folder text NOT NULL, filename text NOT NULL, payload jsonb,
    PRIMARY KEY(folder,filename),
    FOREIGN KEY(folder,filename) REFERENCES books(folder,filename) ON DELETE CASCADE ON UPDATE CASCADE
  );
  CREATE TABLE IF NOT EXISTS reader_audio (
    line_id text NOT NULL, profile text NOT NULL, PRIMARY KEY(line_id,profile)
  );
  CREATE TABLE IF NOT EXISTS reader_audio_gc (line_id text PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS reader_imports (kind text PRIMARY KEY);
`;

const conflict = () => Object.assign(new Error('The document changed.'), { status: 409 });

export class ReaderCatalog extends ChunkCatalog {
  readonly calendar: CalendarStore;
  readonly scans: OcrRuns;
  constructor(pool: Pool) { super(pool); this.calendar = new CalendarStore(pool, true); this.scans = new OcrRuns(pool); }

  flushRetired(cache: CacheLocation, busy: (book: PageEditBook) => boolean) {
    return flushRetiredChunks(this.pool, cache, busy);
  }

  async book({ folder, filename }: PageEditBook) {
    const { rows: [row] } = await this.pool.query(`
      SELECT b.size, b.modified_at, b.registered_at, e.revision, p.folder IS NOT NULL AS pending,
        w.physical_revision, w.source_identity, c.alias, s.revision AS verified_revision, s.digest, s.identity,
        d.revision AS dev_revision, d.digest AS dev_digest, d.identity AS dev_identity
      FROM books b LEFT JOIN pdf_page_edit_versions e USING(folder,filename)
      LEFT JOIN pdf_page_edit_pending p USING(folder,filename)
      LEFT JOIN pdf_chunk_writeback w USING(folder,filename)
      LEFT JOIN reader_pdf_chunks c ON c.folder=b.folder AND c.filename=b.filename AND NOT c.development
      LEFT JOIN reader_pdf_sources s ON s.folder=b.folder AND s.filename=b.filename AND NOT s.development
      LEFT JOIN reader_pdf_sources d ON d.folder=b.folder AND d.filename=b.filename AND d.development AND $3
      WHERE b.folder=$1 AND b.filename=$2 AND b.available AND b.modified_at IS NOT NULL AND b.size>0
    `, [folder, filename, !pdfitBackgroundTasksEnabled()]);
    if (row?.pending || (row?.physical_revision && !pdfitBackgroundTasksEnabled())) throw new PdfPageEditError('conflict');
    if (!row) return null;
    const size = Number(row.size);
    const modified = Date.parse(row.modified_at);
    const stamp = thumbnailSourceStamp(modified, size);
    const fileRevision = catalogRevision(size, modified);
    const revision = String(row.revision ?? fileRevision);
    const tag = fileRevision + '-' + (row.registered_at ? Date.parse(row.registered_at) : 0) + '-' + revision;
    const confirmed = row.verified_revision === revision ? { digest: row.digest, verifiedIdentity: row.identity }
      : row.dev_revision === revision ? { digest: row.dev_digest, verifiedIdentity: row.dev_identity } : {};
    return { sizeBytes: size, revision, fileRevision, stamp, tag, edited: row.revision != null, ...confirmed,
      ...(row.physical_revision ? { physicalRevision: String(row.physical_revision), sourceIdentity: row.source_identity as string | undefined } : {}),
      ...(row.alias ? { alias: String(row.alias) } : {}) };
  }

  async listBooks() {
    const { rows } = await this.pool.query<{ folder: string; filename: string; size: string; modified_at: string }>(
      'SELECT folder, filename, size, modified_at FROM books WHERE available AND size>0 AND modified_at IS NOT NULL');
    return rows.map(row => ({ folder: row.folder, filename: row.filename,
      stamp: thumbnailSourceStamp(Date.parse(row.modified_at), Number(row.size)) }));
  }

  async read(document: OcrDocument, index: number): Promise<CachedPageOcrRecord | null> {
    if (index > 2147483647) return null;
    const { rows: [row] } = await this.pool.query(`
      SELECT payload FROM reader_ocr_pages WHERE folder=$1 AND filename=$2 AND stamp=$3 AND page_index=$4
    `, [document.folder, document.filename, document.stamp, index]);
    return row?.payload ?? null;
  }

  async pageCount({ folder, filename, stamp }: Pick<OcrDocument, 'folder' | 'filename' | 'stamp'>) {
    const { rows } = await this.pool.query<{ pages: number }>(`
      SELECT pages FROM reader_page_counts WHERE folder=$1 AND filename=$2 AND stamp=$3
    `, [folder, filename, stamp]);
    return rows[0]?.pages;
  }

  async saveCount({ folder, filename }: PageEditBook, stamp: string, count: number, client: Pick<Pool, 'query'> = this.pool) {
    if (!Number.isSafeInteger(count) || count <= 0) return;
    const [time, size] = stamp.split('-');
    await client.query(`INSERT INTO reader_page_counts AS c(folder,filename,stamp,pages)
      SELECT folder,filename,$3,$4 FROM books WHERE folder=$1 AND filename=$2 AND size=$5 AND modified_at=$6
        AND NOT EXISTS(SELECT 1 FROM pdf_chunk_writeback WHERE folder=$1 AND filename=$2)
      FOR SHARE
      ON CONFLICT(folder,filename) DO UPDATE SET stamp=excluded.stamp,pages=excluded.pages
      WHERE (c.stamp,c.pages) IS DISTINCT FROM (excluded.stamp,excluded.pages)`,
      [folder, filename, stamp, count, size, new Date(Number(time)).toISOString()]);
  }

  async blankPages(document: OcrDocument) {
    const { rows } = await this.pool.query<{ page_index: number }>(`
      SELECT page_index FROM reader_ocr_pages WHERE folder=$1 AND filename=$2 AND stamp=$3
        AND payload->>'source'='blank' ORDER BY page_index
    `, [document.folder, document.filename, document.stamp]);
    return rows.map(row => row.page_index);
  }

  async speechPages({ folder, filename, stamp }: OcrDocument, profile: string | null) {
    // Count cached lines in the database. Only legacy scripts need IDs derived in Node.
    const { rows } = await this.pool.query<{
      pageIndex: number; total: number; ready: number; legacy: CachedPageOcrRecord['speech'] | null;
    }>(`
      SELECT page_index AS "pageIndex", jsonb_array_length(speech->'sentences') AS total,
        (SELECT count(*)::int FROM jsonb_array_elements_text(speech->'lineIds') AS line(id)
          JOIN reader_audio ON line_id=line.id AND profile=$4) AS ready,
        CASE WHEN speech->'lineIds' IS NULL AND $4 IS NOT NULL THEN speech END AS legacy
      FROM (SELECT page_index, payload->'speech' AS speech FROM reader_ocr_pages
        WHERE folder=$1 AND filename=$2 AND stamp=$3 AND jsonb_typeof(payload->'speech'->'sentences')='array') scripts
      ORDER BY page_index
    `, [folder, filename, stamp, profile]);
    const legacy = new Map(rows.filter(row => row.legacy).map(row => [row.pageIndex, speechLineIds(row.legacy!)]));
    const cached = new Set(profile && legacy.size ? await this.ready([...legacy.values()].flat(), profile) : []);
    return rows.filter(row => row.total > 0).map(({ pageIndex, total, ready }) => ({
      pageIndex, total, ready: legacy.get(pageIndex)?.filter(id => cached.has(id)).length ?? ready,
    }));
  }

  async write(book: PageEditBook & { scanToken?: string }, stamp: string, index: number, record: CachedPageOcrRecord | null, importing = false, expected?: CachedPageOcrRecord | null) {
    const { folder, filename } = book;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [current] } = await client.query(`
        SELECT size,modified_at FROM books b WHERE folder=$1 AND filename=$2 AND available
          AND NOT EXISTS(SELECT 1 FROM pdf_page_edit_pending p WHERE (p.folder,p.filename)=(b.folder,b.filename))
          AND NOT EXISTS(SELECT 1 FROM pdf_chunk_writeback w WHERE (w.folder,w.filename)=(b.folder,b.filename))
        FOR SHARE
      `, [folder, filename]);
      if (!current || thumbnailSourceStamp(Date.parse(current.modified_at), Number(current.size)) !== stamp) {
        if (!importing) throw conflict();
        await client.query('ROLLBACK');
        return;
      }
      if (book.scanToken) {
        const held = await client.query(`SELECT 1 FROM reader_ocr_runs WHERE folder=$1 AND filename=$2 AND token=$3
          AND NOT cancel_requested AND expires_at>clock_timestamp() FOR SHARE`, [folder, filename, book.scanToken]);
        if (!held.rowCount) throw conflict();
      }
      // The edit, its dependent speech/summary and the index commit together.
      // Take the page lock even when the first writer has no row to lock yet.
      if (expected !== undefined) {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['reader-page', folder, filename, index])]);
        const check = await client.query(`SELECT payload IS NOT DISTINCT FROM $5::jsonb AS matches
          FROM reader_ocr_pages WHERE folder=$1 AND filename=$2 AND page_index=$3 AND stamp=$4 FOR UPDATE`,
          [folder, filename, index, stamp, expected]);
        if (!(check.rows[0]?.matches ?? (expected === null))) throw conflict();
      }
      if (record?.pageCount) await this.saveCount(book, stamp, record.pageCount, client);
      if (record) record = { ...record, text: record.text.replaceAll('\u0000', '') };
      if (importing && record && !record.edited) {
        const { rows: [indexed] } = await client.query(`SELECT COALESCE(embedding_body,body) AS text
          FROM book_page_ocr_search WHERE folder=$1 AND filename=$2 AND page_index=$3
            AND source_size=$4 AND source_modified_at=$5`, [folder, filename, index, current.size, current.modified_at]);
        if (indexed && indexed.text !== record.text) {
          await client.query('COMMIT');
          return;
        }
      }
      const saved = await client.query(`
        INSERT INTO reader_ocr_pages(folder,filename,page_index,stamp,payload) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT(folder,filename,page_index) DO UPDATE SET stamp=excluded.stamp, payload=excluded.payload
        WHERE NOT $6 OR reader_ocr_pages.stamp<>excluded.stamp
      `, [folder, filename, index, stamp, record, importing]);
      if (saved.rowCount) {
        if (!record || record.source === 'blank') await removePageOcrSearchText(client, folder, filename, stamp, index);
        else await savePageOcrSearchText(client, folder, filename, stamp, index, record.text);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async restoredPages() {
    const { rows } = await this.pool.query<{folder: string; filename: string; stamp: string; page_index: number}>(
      'SELECT folder,filename,stamp,page_index FROM reader_ocr_pages');
    return new Set(rows.map(r => JSON.stringify([r.folder, r.filename, r.stamp, r.page_index])));
  }

  async importOnce(kind: string, work: () => Promise<void>) {
    if ((await this.pool.query('SELECT 1 FROM reader_imports WHERE kind=$1', [kind])).rowCount) return;
    await work();
    await this.pool.query('INSERT INTO reader_imports VALUES ($1) ON CONFLICT DO NOTHING', [kind]);
  }

  async rememberFolders(names: string[]) {
    await this.pool.query(`INSERT INTO folders(name,color) SELECT unnest($1::text[]),'#3b82f6'
      ON CONFLICT(name) DO NOTHING`, [names]);
  }

  async bookstoreContents(book: PageEditBook, isbn: string | undefined,
    load: () => Promise<{ title: string; contents: string } | null>) {
    const version = await this.book(book);
    if (!version) return null;
    const key = JSON.stringify([version.tag, book.filename, isbn]);
    const args = [book.folder, book.filename, key];
    const { rows: [row] } = await this.pool.query(`SELECT payload FROM reader_bookstore_contents
      WHERE folder=$1 AND filename=$2 AND lookup_key=$3
        AND checked_at > now() - CASE WHEN payload IS NULL THEN interval '1 hour' ELSE interval '1 day' END`, args);
    if (row) return row.payload;
    const result = await load();
    await this.pool.query(`INSERT INTO reader_bookstore_contents(folder,filename,lookup_key,payload)
      SELECT folder,filename,$3,$4 FROM books WHERE folder=$1 AND filename=$2 AND available
      ON CONFLICT(folder,filename) DO UPDATE SET lookup_key=excluded.lookup_key,
        payload=excluded.payload,checked_at=now()`, [...args, result]);
    return result;
  }

  async cover(folder: string, filename: string): Promise<CoverOverrideRecord | null> {
    const { rows: [row] } = await this.pool.query(`SELECT c.payload FROM reader_covers c
      JOIN books b USING(folder,filename) WHERE c.folder=$1 AND c.filename=$2 AND b.available`, [folder, filename]);
    return row?.payload ? { ...row.payload, folder, filename } : null;
  }

  async listCovers() {
    const { rows } = await this.pool.query(`SELECT c.folder,c.filename,c.payload FROM reader_covers c
      JOIN books b USING(folder,filename) WHERE b.available AND c.payload IS NOT NULL`);
    return rows.map(({ folder, filename, payload }) => ({ ...payload, folder, filename } as CoverOverrideRecord));
  }

  async setCover(book: PageEditBook, payload: CoverOverrideRecord | null, importing = false) {
    await this.pool.query(`INSERT INTO reader_covers(folder,filename,payload)
      SELECT folder,filename,$3 FROM books WHERE folder=$1 AND filename=$2 AND available
      ON CONFLICT(folder,filename) DO UPDATE SET payload=excluded.payload WHERE NOT $4`,
      [book.folder, book.filename, payload, importing]);
  }

  async ready(ids: string[], profile: string) {
    const { rows } = await this.pool.query('SELECT line_id FROM reader_audio WHERE profile=$1 AND line_id=ANY($2)', [profile, ids]);
    const set = new Set(rows.map(row => row.line_id));
    return ids.filter(id => set.has(id));
  }

  async audio(id: string, profile: string, present: boolean) {
    await this.pool.query(present ? 'INSERT INTO reader_audio VALUES ($1,$2) ON CONFLICT DO NOTHING'
      : 'DELETE FROM reader_audio WHERE line_id=$1 AND profile=$2', [id, profile]);
  }

  async removeAudio(ids: string[]) {
    await this.pool.query(`WITH obsolete AS (DELETE FROM reader_audio WHERE line_id=ANY($1::text[]))
      INSERT INTO reader_audio_gc(line_id) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING`, [ids]);
  }

  async cleanAudio(remove: (id: string) => Promise<void>) {
    const { rows } = await this.pool.query<{ line_id: string }>('SELECT line_id FROM reader_audio_gc LIMIT 100');
    for (const { line_id } of rows) {
      await remove(line_id);
      await this.pool.query(`WITH obsolete AS (DELETE FROM reader_audio WHERE line_id=$1)
        DELETE FROM reader_audio_gc WHERE line_id=$1`, [line_id]);
    }
  }
}
