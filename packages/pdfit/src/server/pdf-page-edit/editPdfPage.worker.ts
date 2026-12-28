import { parentPort } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { PDF_CHUNK_SIZE, type PdfChunkManifest } from '../../common/protocol/pdfChunks.js';
import { editPdfOperations, type PdfPageEditInput, type PdfPageEditResult as Result } from './editPdfOperations.js';
export type { PdfPageEditInput } from './editPdfOperations.js';

export interface EditedChunk {
  bytes: Uint8Array;
  pages: PdfChunkManifest['pages'];
  hash: string;
}
export type PdfPageEditResult = Result & { chunks?: EditedChunk[] };

// This extra copy is only needed on the insertion which crosses 40 pages.
async function split(bytes: Uint8Array, count: number) {
  if (count <= PDF_CHUNK_SIZE * 2) return [bytes];
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const indices = pdf.getPageIndices();
  const files = [];
  for (const part of [indices.slice(0, PDF_CHUNK_SIZE), indices.slice(PDF_CHUNK_SIZE)]) {
    const out = await PDFDocument.create();
    for (const page of await out.copyPages(pdf, part)) out.addPage(page);
    files.push(await out.save({ objectsPerTick: Infinity, updateFieldAppearances: false }));
  }
  return files;
}

async function editedChunks(bytes: Uint8Array, count: number) {
  const { pdfium, describe } = await import('../pdf-chunks/pdfium.js');
  const pdf = await pdfium();
  const wasm = pdf.pdfium as typeof pdf.pdfium & { HEAPU8: Uint8Array };
  const chunks: EditedChunk[] = [];
  for (const data of await split(bytes, count)) {
    const pointer = wasm.wasmExports.malloc(data.length);
    if (!pointer) return;
    let doc = 0;
    try {
      wasm.HEAPU8.set(data, pointer);
      doc = pdf.FPDF_LoadMemDocument(pointer, data.length, '');
      if (!doc) return;
      const pages = describe(pdf, doc, pdf.FPDF_GetPageCount(doc));
      if (!pages?.length) return;
      chunks.push({ bytes: data, pages, hash: createHash('sha256').update(data).digest('hex') });
    } finally {
      if (doc) pdf.FPDF_CloseDocument(doc);
      wasm.wasmExports.free(pointer);
    }
  }
  return chunks;
}

if (!parentPort) throw new Error('PDF page editing requires a worker.');
const port = parentPort;
port.on('message', async ({ source, input, chunk }: { source: Uint8Array; input: PdfPageEditInput; chunk: boolean }) => {
  const result = await editPdfOperations(source, [input]);
  if (chunk && 'bytes' in result) {
    const chunks = await editedChunks(result.bytes, result.change.pageCount);
    if (!chunks) return port.postMessage({ error: 'unsupported' });
    return port.postMessage({ change: result.change, bytes: chunks[0].bytes, chunks },
      chunks.map(part => part.bytes.buffer as ArrayBuffer));
  }
  port.postMessage(result, 'bytes' in result ? [result.bytes.buffer as ArrayBuffer] : []);
});
