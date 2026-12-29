import { init } from '@embedpdf/pdfium';
import wasmUrl from '@embedpdf/pdfium/pdfium.wasm?url';
import { splitExternal } from './splitExternal.js';

self.onmessage = async ({ data }: MessageEvent<Blob>) => {
  try {
    const [wasmBinary, bytes] = await Promise.all([fetch(wasmUrl).then(r => r.arrayBuffer()), data.arrayBuffer()]);
    const pdf = await init({ wasmBinary: new Uint8Array(wasmBinary) });
    pdf.PDFiumExt_Init();
    self.postMessage(splitExternal(pdf, new Uint8Array(bytes), value => self.postMessage(value)));
  } catch {
    self.postMessage({ error: true });
  }
};
