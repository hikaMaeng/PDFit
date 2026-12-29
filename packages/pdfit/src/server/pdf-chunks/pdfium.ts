import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { init } from '@embedpdf/pdfium';
import type { Pdf } from '../../common/pdfGeometry.js';
export { describe, type Pdf } from '../../common/pdfGeometry.js';

const require = createRequire(import.meta.url);
let engine: Promise<Pdf> | undefined;

export function pdfium() {
  return engine ??= readFile(require.resolve('@embedpdf/pdfium/pdfium.wasm')).then(async wasmBinary => {
    const pdf = await init({ wasmBinary });
    pdf.PDFiumExt_Init();
    return pdf;
  }).catch(error => { engine = undefined; throw error; });
}
