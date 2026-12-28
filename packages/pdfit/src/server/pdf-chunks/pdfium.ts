import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { init } from '@embedpdf/pdfium';
import type { PdfChunkManifest } from '../../common/protocol/pdfChunks.js';

export type Pdf = Awaited<ReturnType<typeof init>>;
const require = createRequire(import.meta.url);
let engine: Promise<Pdf> | undefined;

export function pdfium() {
  return engine ??= readFile(require.resolve('@embedpdf/pdfium/pdfium.wasm')).then(async wasmBinary => {
    const pdf = await init({ wasmBinary });
    pdf.PDFiumExt_Init();
    return pdf;
  }).catch(error => { engine = undefined; throw error; });
}

export function describe(pdf: Pdf, doc: number, pageCount: number) {
  const wasm = pdf.pdfium as typeof pdf.pdfium & { HEAPU8: Uint8Array };
  const dimensions = wasm.wasmExports.malloc(8);
  if (!dimensions) throw new Error('PDF dimensions unavailable');
  const pages: PdfChunkManifest['pages'] = [];
  try {
    for (let index = 0; index < pageCount; ++index) {
      if (!pdf.FPDF_GetPageSizeByIndexF(doc, index, dimensions)) return;
      // Match PDFGPU's extractManifest. This ABI already rotates width/height
      // for quarter-turn codes. PDFGPU swaps only for explicit degree values.
      const [w, h] = new Float32Array(wasm.HEAPU8.buffer, dimensions, 2);
      if (!(w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h))) return;
      const raw = pdf.EPDF_GetPageRotationByIndex(doc, index);
      const rotation = [90, 180, 270].includes(raw) ? raw : 0;
      const swap = rotation === 90 || rotation === 270;
      pages.push({ index, widthPts: swap ? h : w, heightPts: swap ? w : h, rotation });
    }
    return pages;
  } finally {
    wasm.wasmExports.free(dimensions);
  }
}
