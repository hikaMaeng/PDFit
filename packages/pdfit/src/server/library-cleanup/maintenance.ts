import path from 'node:path';
import { lstat, readdir, rmdir, unlink } from 'node:fs/promises';
import type { Pool } from 'pg';
import { EmbeddingStore } from '../embedding/store.js';
import { speechLineIds } from '../page-speech/audioCache.js';
import { validBook } from '../pdf-chunks/storage.js';
import { purgeLibraryRecords } from '../postgres/libraryRemoval.js';
import { inTransaction } from '../postgres/transaction.js';
import { createFilesystemService, createLibraryPathCheck } from '../services/filesystem.js';
import { cacheExists, cachedBooks, collectChunks, type CacheLocation } from './chunks.js';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const absent = (e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; return null; };

async function audioCleanup(pool: Pool, root: string, apply: boolean) {
  const check = createLibraryPathCheck(root);
  await check(root, true);
  const used = new Set<string>();
  let cursor = ['', '', -1];
  for (;;) {
    const { rows } = await pool.query(`SELECT folder,filename,page_index,payload->'speech' AS speech,payload->'summary' AS summary
      FROM reader_ocr_pages WHERE (folder,filename,page_index)>($1,$2,$3)
        AND (payload ? 'speech' OR payload ? 'summary') ORDER BY folder,filename,page_index LIMIT 500`, cursor);
    if (!rows.length) break;
    for (const row of rows) {
      for (const id of [...speechLineIds(row.speech), ...(row.summary?.lineIds ?? [])]) used.add(id);
    }
    const last = rows.at(-1);
    cursor = [last.folder,last.filename,last.page_index];
  }
  const { rows } = await pool.query('SELECT line_id FROM reader_audio UNION SELECT line_id FROM reader_audio_gc');
  const ids = new Set<string>(rows.map(row => row.line_id));
  const dirs = await readdir(root, { withFileTypes: true }).catch(absent);
  for (const dir of dirs ?? []) if (dir.isDirectory() && uuid.test(dir.name)) ids.add(dir.name);
  const result = { lines: 0, files: 0, bytes: 0, skipped: 0 };
  for (const id of ids) {
    if (used.has(id)) continue;
    if (!uuid.test(id)) { result.skipped++; continue; }
    const dir = path.join(root, id);
    await check(dir, true);
    const entries = await readdir(dir, {withFileTypes:true}).catch(absent);
    let unknown = false;
    for (const entry of entries ?? []) {
      if (!entry.isFile() || !/^[a-f0-9]{64}\.mp3$/i.test(entry.name)) { unknown = true; continue; }
      const file = path.join(dir,entry.name);
      await check(file);
      result.bytes += (await lstat(file)).size;
      result.files++;
      if (apply) await unlink(file);
    }
    if (unknown) { result.skipped++; continue; }
    result.lines++;
    if (apply) {
      if (entries) await rmdir(dir).catch(absent);
      await pool.query('WITH removed AS (DELETE FROM reader_audio WHERE line_id=$1) DELETE FROM reader_audio_gc WHERE line_id=$1',[id]);
    }
  }
  return result;
}

export async function cleanOrphanChunks(pool: Pool, cache: CacheLocation, apply: boolean) {
  const chunks = { files: 0, bytes: 0, skipped: 0, protectedBooks: 0 };
  for await (const book of cachedBooks(cache)) {
    const protectedBook = await pool.query(`SELECT FROM books WHERE lower(folder)=lower($1) AND lower(filename)=lower($2)
      UNION ALL SELECT FROM library_file_operations WHERE ($1,$2) IN
        ((source_folder,source_filename),(destination_folder,destination_filename))
      UNION ALL SELECT FROM pdf_page_edit_pending WHERE folder=$1 AND filename=$2`,
      [book.folder,book.filename]);
    if (protectedBook.rowCount) { chunks.protectedBooks++; continue; }
    const result = await collectChunks(cache, book, apply);
    chunks.files += result.files;
    chunks.bytes += result.bytes;
    chunks.skipped += result.skipped;
  }
  return chunks;
}

export async function cleanLibrary(pool: Pool, options: {
  booksRoot: string; rootFolderName: string; assetsRoot: string; apply: boolean; includeMetadata: boolean;
}) {
  const { apply, booksRoot, assetsRoot, includeMetadata } = options;
  const fs = createFilesystemService(booksRoot, options.rootFolderName, undefined, true);
  const cache = { cacheRoot: path.join(booksRoot,'__chunk'), rootFolderName: fs.rootFolderName };
  const check = createLibraryPathCheck(booksRoot);
  await check(booksRoot);
  if ((await pool.query(`SELECT FROM library_file_operations UNION ALL SELECT FROM pdf_page_edit_pending
    UNION ALL SELECT FROM pdf_chunk_writeback LIMIT 1`)).rowCount) throw new Error('Pending file operations or edits');
  if (apply && includeMetadata) {
    const { rows: [anchor] } = await pool.query(`SELECT folder,filename FROM books
      WHERE available AND size>0 ORDER BY registered_at DESC NULLS LAST LIMIT 1`);
    if (anchor) {
      if (!validBook(anchor)) throw new Error('Invalid library reference');
      await check(fs.getFilePath(anchor.folder,anchor.filename));
    }
  }
  await cacheExists(cache);
  const stale = await pool.query(`${apply
    ? "UPDATE reader_pdf_chunk_status s SET state='pending',job_id=gen_random_uuid(),pages=NULL,physical_revision=NULL,source=jsonb_build_array(b.folder,b.filename,b.size,b.modified_at,extract(epoch from b.registered_at)) FROM books b"
    : 'SELECT FROM reader_pdf_chunk_status s,books b'}
    WHERE s.folder=b.folder AND s.filename=b.filename AND b.available AND b.size>0
      AND (s.source->>0,s.source->>1) IS DISTINCT FROM (b.folder,b.filename)`);
  const metadata = {
    candidates: 0, removed: 0, protectedBooks: 0,
    paths: includeMetadata && !apply ? [] as { folder: string; filename: string }[] : undefined,
  };
  const { rows } = await pool.query(`WITH refs AS (
    SELECT folder,filename FROM books WHERE size=0 AND modified_at='' AND registered_at IS NULL
    UNION SELECT folder,filename FROM book_tags UNION SELECT folder,filename FROM book_favorites
    UNION SELECT folder,filename FROM reading_progress UNION SELECT folder,filename FROM viewer_state
    UNION SELECT folder,filename FROM book_outlines UNION SELECT folder,filename FROM bookmarks
    UNION SELECT folder,filename FROM reading_sessions WHERE source=''
    UNION SELECT folder,filename FROM reading_plans WHERE source=''
  ) SELECT folder,filename FROM refs r WHERE NOT EXISTS (SELECT FROM books b
    WHERE lower(b.folder)=lower(r.folder) AND lower(b.filename)=lower(r.filename)
    AND (b.size<>0 OR b.modified_at<>'' OR b.registered_at IS NOT NULL OR NOT b.available))`);
  const docs = await pool.query(`SELECT document_id FROM annotations UNION SELECT document_id FROM sticker_placements`);
  const refs = new Map(rows.map(row => [JSON.stringify([row.folder,row.filename]),row]));
  for (const {document_id} of docs.rows) {
    const match = /^\/api\/folders\/([^/]+)\/files\/([^/?]+)$/.exec(document_id);
    if (!match) continue;
    let folder, filename;
    try { folder=decodeURIComponent(match[1]); filename=decodeURIComponent(match[2]); } catch { continue; }
    if (document_id !== '/api/folders/'+encodeURIComponent(folder)+'/files/'+encodeURIComponent(filename)) continue;
    refs.set(JSON.stringify([folder,filename]), {folder,filename});
  }
  for (const ref of refs.values()) {
    if (!validBook(ref)) { metadata.protectedBooks++; continue; }
    const file = fs.getFilePath(ref.folder,ref.filename);
    await check(file,true);
    if (await lstat(file).catch(absent)) { metadata.protectedBooks++; continue; }
    await check(booksRoot);
    const eligible = await inTransaction(pool, async client => {
      const args = [ref.folder,ref.filename];
      if (apply && includeMetadata) await client.query('SELECT lock_book_clip_count($1,$2)',args);
      if ((await client.query(`SELECT FROM books WHERE lower(folder)=lower($1) AND lower(filename)=lower($2)
        AND (size<>0 OR modified_at<>'' OR registered_at IS NOT NULL OR NOT available)`,args)).rowCount) return false;
      if (apply && includeMetadata) await purgeLibraryRecords(client, ref.folder,ref.filename);
      return true;
    });
    if (eligible) {
      metadata.candidates++;
      metadata.paths?.push({ folder: ref.folder, filename: ref.filename });
      if (apply && includeMetadata) metadata.removed++;
    }
  }
  const chunks = await cleanOrphanChunks(pool,cache,apply);
  const bookstore = await pool.query(`${apply ? 'DELETE' : 'SELECT'} FROM bookstore_links l
    WHERE NOT EXISTS(SELECT FROM books b WHERE b.filename=l.filename AND b.size>0)`);
  const embeddings = new EmbeddingStore(pool);
  const orphanEmbeddings = await embeddings.collectUnreferenced(apply);
  const audio = await audioCleanup(pool,path.join(assetsRoot,'speech-audio'),apply);
  return { apply, chunks, staleStatus: stale.rowCount, metadata, bookstore: bookstore.rowCount, embeddings: orphanEmbeddings, audio };
}
