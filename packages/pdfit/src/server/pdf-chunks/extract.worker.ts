import { createHash, randomUUID } from 'node:crypto';
import { readSync, writeSync } from 'node:fs';
import { open, unlink, type FileHandle } from 'node:fs/promises';
import { pdfium, describe, type Pdf } from './pdfium.js';
import type { StoredChunk } from '../postgres/pdfChunks.js';
import { defineTask } from '../tasks/taskProtocol.js';
import { createLibraryPathCheck } from '../services/filesystem.js';
import { createLibraryVolumeGuard } from '../services/libraryVolume.js';
import { pdfDigest } from '../pdf-page-edit/source.js';
import { openLocalPdfVersion } from '../pdf-page-edit/localFile.js';
import { PDF_PAGE_EDIT_MAX_BYTES } from '../../common/protocol/pdf-page-edit/index.js';
import { checkDirectory, chunkIdentity, chunkPath, directory,
  publishChunk, reserveDisk, type ChunkJob, type ChunkSource } from './storage.js';

export type Extraction = 'ready' | 'unsupported' | 'conflict' | { count: number; digest: string };
// The task scheduler limits concurrent readers. Keep a small page cache only for
// this open file: PDFium often asks for consecutive tiny blocks on network drives.
function fileReader(handle: FileHandle, size: number, pdf: Pdf) {
  const blockSize = 64 * 1024;
  const blocks = new Map<number, Buffer>();
  let failed = false;
  const read = pdf.pdfium.addFunction((_arg: number, position: number, pointer: number, length: number) => {
    position >>>= 0;
    pointer >>>= 0;
    length >>>= 0;
    const heap = (pdf.pdfium as typeof pdf.pdfium & { HEAPU8: Uint8Array }).HEAPU8;
    try {
      if (position + length > size || pointer + length > heap.length || failed) throw new Error('Invalid read');
      while (length) {
        const offset = position % blockSize;
        const start = position - offset;
        let block = blocks.get(start);
        if (!block) {
          block = Buffer.allocUnsafe(Math.min(blockSize, size - start));
          for (let done = 0; done < block.length;) {
            const n = readSync(handle.fd, block, done, block.length - done, start + done);
            if (!n) throw new Error('Short read');
            done += n;
          }
          if (blocks.size >= 128) blocks.delete(blocks.keys().next().value!);
          blocks.set(start, block);
        }
        const n = Math.min(length, block.length - offset);
        heap.set(block.subarray(offset, offset + n), pointer);
        length -= n;
        pointer += n;
        position += n;
      }
      return 1;
    } catch {
      failed = true;
      return 0;
    }
  }, 'iiiii');
  return { read, failed: () => failed };
}

async function split(pdf: Pdf, doc: number, source: ChunkSource, { start, end, fileKey }: StoredChunk,
  unchanged: () => Promise<boolean>): Promise<Extraction> {
  const file = chunkPath(source, fileKey);
  const temp = file + '.' + randomUUID() + '.part';
  const out = await open(temp, 'wx', 0o600);
  const hash = createHash('sha256');
  const wasm = pdf.pdfium as typeof pdf.pdfium & { HEAPU8: Uint8Array };
  let ioError: unknown;
  let bytes = 0;
  let writer: number | undefined;
  let target = 0;
  let access = 0;
  try {
    target = pdf.FPDF_CreateNewDocument();
    if (!target || !pdf.FPDF_ImportPages(target, doc, start + '-' + end, 0) ||
        pdf.FPDF_GetPageCount(target) !== end - start + 1) return 'unsupported';
    writer = wasm.addFunction((_arg: number, position: number, length: number) => {
      position >>>= 0;
      length >>>= 0;
      const data = wasm.HEAPU8.subarray(position, position + length);
      if (ioError || data.length !== length) return 0;
      try {
        for (let done = 0; done < length;) {
          const n = writeSync(out.fd, data, done, length - done);
          if (!n) throw new Error('Short write');
          done += n;
        }
        hash.update(data);
        bytes += length;
        return 1;
      } catch (error) {
        ioError = error;
        return 0;
      }
    }, 'iiii');
    access = wasm.wasmExports.malloc(8);
    if (!access || writer === undefined) throw new Error('Could not allocate PDF writer');
    new Uint32Array(wasm.HEAPU8.buffer, access, 2).set([1, writer]);
    const saved = pdf.FPDF_SaveAsCopy(target, access, 2);
    if (ioError) throw ioError;
    if (!saved || !bytes) return 'unsupported';
    await out.close();
    if (!await unchanged()) return 'conflict';
    const pages = describe(pdf, target, end - start + 1);
    if (!pages) return 'unsupported';
    await publishChunk(source, fileKey, temp, pages, hash.digest('hex'));
    return 'ready';
  } finally {
    if (access) wasm.wasmExports.free(access);
    if (writer !== undefined) wasm.removeFunction(writer);
    if (target) pdf.FPDF_CloseDocument(target);
    await out.close();
    await unlink(temp).catch(() => undefined);
  }
}

export default defineTask<ChunkJob, Extraction>({
  async run(job) {
    const { source } = job;
    if (job.missing?.length === 0) return 'ready';
    await checkDirectory(source.cacheRoot, directory(source), true);
    await reserveDisk(source.cacheRoot);
    const pdf = await pdfium();
    const volume = createLibraryVolumeGuard();
    const { handle, stat } = await openLocalPdfVersion(volume, source.sourcePath, source.physicalRevision,
      createLibraryPathCheck(source.booksRoot), 16_000);
    try {
      if (chunkIdentity(stat) !== source.identity) return 'conflict';
      if (stat.size < 1n || stat.size > 0xffffffffn) return 'unsupported';
      const wasm = pdf.pdfium as typeof pdf.pdfium & { HEAPU8: Uint8Array };
      const reader = fileReader(handle, Number(stat.size), pdf);
      const access = wasm.wasmExports.malloc(12);
      const unchanged = async () => !reader.failed() && chunkIdentity(await handle.stat({ bigint: true })) === source.identity;
      let doc = 0;
      try {
        if (!access) throw new Error('Could not allocate PDF reader');
        new Uint32Array(wasm.HEAPU8.buffer, access, 3).set([Number(stat.size), reader.read, 0]);
        doc = pdf.FPDF_LoadCustomDocument(access, '');
        if (reader.failed()) throw new Error('Could not read PDF source');
        if (!doc || pdf.FPDF_GetSecurityHandlerRevision(doc) >= 0 ||
            pdf.FPDF_GetSignatureCount(doc) !== 0) return 'unsupported';
        const form = pdf.FPDF_GetFormType(doc);
        // PDFium reports FPDF_FORMTYPE_ACRO_FORM even for /Fields [].
        if (form !== 0 && (form !== 1 || stat.size > PDF_PAGE_EDIT_MAX_BYTES)) return 'unsupported';
        const count = pdf.FPDF_GetPageCount(doc);
        if (!Number.isSafeInteger(count) || count < 1) return 'unsupported';
        // Splitting can strip the original document's permissions dictionary.
        // Check forms even when repairing an existing plan without an inspection job.
        let digest: string | undefined;
        if (form === 1 || (!job.missing && stat.size <= PDF_PAGE_EDIT_MAX_BYTES)) {
          const { loadEditablePdf, hasEmptyAcroForm } = await import('../pdf-page-edit/editPdfOperations.js');
          const data = await handle.readFile();
          digest = createHash('sha256').update(data).digest('hex');
          const editable = await loadEditablePdf(data);
          if ('error' in editable || editable.getPageCount() !== count ||
              (form === 1 && !hasEmptyAcroForm(editable))) return 'unsupported';
        }
        if (!job.missing || job.pageCount !== count) return { count, digest: digest ?? await pdfDigest(volume, handle, stat) };
        for (const range of job.missing) {
          const result = await split(pdf, doc, source, range, unchanged);
          if (reader.failed()) throw new Error('Could not read PDF source');
          if (result !== 'ready') return result;
          if (job.completed) Atomics.add(job.completed, 0, 1);
        }
        return 'ready';
      } finally {
        if (doc) pdf.FPDF_CloseDocument(doc);
        if (access) wasm.wasmExports.free(access);
        wasm.removeFunction(reader.read);
      }
    } finally {
      await handle.close();
    }
  },
});
