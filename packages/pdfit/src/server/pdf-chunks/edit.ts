import { createHash, randomBytes } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { isPdfPageInsertion, PDF_PAGE_EDIT_MAX_BYTES, type PdfPageEditChange, type PdfPageEditProgress } from '../../common/protocol/pdf-page-edit/index.js';
import { editPdfPage, PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import type { EditedChunk, PdfPageEditInput } from '../pdf-page-edit/editPdfPage.worker.js';
import type { ChunkService } from './service.js';
import { checkDirectory, chunkPath, openChunk, publishChunk, reserveDisk, type ChunkSource } from './storage.js';

type Target = NonNullable<Awaited<ReturnType<ChunkService['editTarget']>>>;
type Replacement = { fileKey: string; length: number };

async function read(target: Target) {
  const current = await openChunk(target.source, target.chunk);
  if (!current) throw new PdfPageEditError('conflict');
  const { handle, size, hash } = current;
  try {
    if (size > PDF_PAGE_EDIT_MAX_BYTES) throw new PdfPageEditError('too-large');
    const bytes = new Uint8Array(size);
    const digest = createHash('sha256');
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await handle.read(bytes, offset, Math.min(size - offset, 1024 * 1024), offset);
      if (!bytesRead) throw new PdfPageEditError('conflict');
      digest.update(bytes.subarray(offset, offset + bytesRead));
      offset += bytesRead;
    }
    if (digest.digest('hex') !== hash) throw new PdfPageEditError('conflict');
    return bytes;
  } finally {
    await handle.close();
  }
}

async function publish(source: ChunkSource, chunk: EditedChunk): Promise<Replacement> {
  const fileKey = randomBytes(16).toString('hex');
  const staged = chunkPath(source, fileKey) + '.part';
  const handle = await open(staged, 'wx', 0o600);
  try {
    try {
      await checkDirectory(source.cacheRoot, staged);
      await handle.writeFile(chunk.bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await publishChunk(source, fileKey, staged, chunk.pages, chunk.hash);
    return { fileKey, length: chunk.pages.length };
  } finally {
    await unlink(staged).catch(() => undefined);
  }
}

/** Publish immutable replacements. The caller swaps their keys into the book's
 * range map in the same transaction as the global page count and edit log. */
export async function editChunk(target: Target, input: PdfPageEditInput, progress?: PdfPageEditProgress):
  Promise<{ change: PdfPageEditChange; files: Replacement[] }> {
  const { source, chunk, pages, pageCount } = target;
  const { page, operation } = input;
  if (!Number.isSafeInteger(page) || page < chunk.start || page > chunk.end) throw new PdfPageEditError('invalid');
  if (target.path !== chunkPath(source, chunk.fileKey) || pages.length !== chunk.end - chunk.start + 1 ||
      chunk.start < 1 || chunk.end > pageCount) throw new PdfPageEditError('conflict');
  await checkDirectory(source.cacheRoot, target.path);
  const delta = isPdfPageInsertion(operation) ? 1 : operation === 'delete' ? -1 : 0;
  if (pageCount + delta < 1) throw new PdfPageEditError('last-page');
  if (pages.length + delta === 0) {
    // Removing a single-page range needs no rewrite and must not delete its file:
    // readers of the previous generation can still be using that immutable key.
    progress?.('reading');
    const existing = await openChunk(source, chunk);
    if (!existing) throw new PdfPageEditError('conflict');
    await existing.handle.close();
    progress?.('editing');
    progress?.('writing');
    return { change: { page, operation, pageCount: pageCount - 1 }, files: [] };
  }
  await reserveDisk(source.cacheRoot);
  const local = { ...input, page: page - chunk.start + 1 };
  return editPdfPage(() => read(target), local, async (_, change, chunks) => {
    if (!chunks?.length || change.pageCount !== pages.length + delta ||
        chunks.reduce((total, part) => total + part.pages.length, 0) !== change.pageCount) {
      throw new PdfPageEditError('conflict');
    }
    await checkDirectory(source.cacheRoot, target.path);
    const files = [];
    for (const part of chunks) files.push(await publish(source, part));
    return { change: { ...change, page, pageCount: pageCount + delta }, files };
  }, progress, 'chunk');
}
