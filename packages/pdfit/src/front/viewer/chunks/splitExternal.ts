import { describe, type Pdf } from '../../../common/pdfGeometry.js';
import { PDF_CHUNK_SIZE, type ChunkProgress, type PdfChunkManifest } from '../../../common/protocol/pdfChunks.js';

// Read-only Drive and sample files have no library catalog entry. Prepare
// independent PDF chunks in the worker before creating a viewer controller.
export function splitExternal(pdf: Pdf, bytes: Uint8Array, report: (value: ChunkProgress) => void) {
  const wasm = pdf.pdfium as typeof pdf.pdfium & { HEAPU8: Uint8Array };
  const input = wasm.wasmExports.malloc(bytes.length);
  if (!input) throw new Error('PDF input allocation failed');
  let doc = 0;
  try {
    wasm.HEAPU8.set(bytes, input);
    doc = pdf.FPDF_LoadMemDocument(input, bytes.length, '');
    if (!doc || pdf.FPDF_GetSecurityHandlerRevision(doc) >= 0 || pdf.FPDF_GetSignatureCount(doc)) {
      throw new Error('Unsupported PDF');
    }
    const pageCount = pdf.FPDF_GetPageCount(doc);
    if (!pageCount) throw new Error('Empty PDF');
    const total = Math.ceil(pageCount / PDF_CHUNK_SIZE);
    const blobs: Blob[] = [];
    const chunks: PdfChunkManifest['chunks'] = [];
    const pages: PdfChunkManifest['pages'] = [];
    for (let start = 1; start <= pageCount; start += PDF_CHUNK_SIZE) {
      const end = Math.min(pageCount, start + PDF_CHUNK_SIZE - 1);
      report({ stage: 'splitting', completed: blobs.length, total, pages: pageCount, start, end });
      const target = pdf.FPDF_CreateNewDocument();
      const writer = pdf.PDFiumExt_OpenFileWriter();
      let out = 0;
      try {
        if (!target || !writer || !pdf.FPDF_ImportPages(target, doc, start + '-' + end, 0) ||
            pdf.FPDF_GetPageCount(target) !== end - start + 1 || !pdf.FPDF_SaveAsCopy(target, writer, 2)) {
          throw new Error('Could not extract PDF pages');
        }
        const size = pdf.PDFiumExt_GetFileWriterSize(writer);
        const geometry = describe(pdf, target, end - start + 1);
        out = wasm.wasmExports.malloc(size);
        if (!geometry || !size || !out || pdf.PDFiumExt_GetFileWriterData(writer, out, size) !== size) {
          throw new Error('Incomplete PDF chunk');
        }
        blobs.push(new Blob([wasm.HEAPU8.slice(out, out + size)], { type: 'application/pdf' }));
        chunks.push({ id: blobs.length, start, end });
        for (const page of geometry) pages.push({ ...page, index: pages.length });
      } finally {
        if (out) wasm.wasmExports.free(out);
        if (writer) pdf.PDFiumExt_CloseFileWriter(writer);
        if (target) pdf.FPDF_CloseDocument(target);
      }
    }
    report({ stage: 'publishing', completed: total, total, pages: pageCount, start: 1, end: pageCount });
    const manifest: PdfChunkManifest = { revision: 'local', generation: 'local', chunkSize: PDF_CHUNK_SIZE, pageCount, pages, chunks };
    return { manifest, blobs };
  } finally {
    if (doc) pdf.FPDF_CloseDocument(doc);
    wasm.wasmExports.free(input);
  }
}
