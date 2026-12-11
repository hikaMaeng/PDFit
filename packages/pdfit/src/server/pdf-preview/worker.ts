import { readSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { parentPort } from 'node:worker_threads';
import { createCanvas, ImageData } from '@napi-rs/canvas';
import { init } from '@embedpdf/pdfium';
import type { PreviewJob, PreviewImage } from './service.js';

const require = createRequire(import.meta.url);
const maxReadBytes = 64 * 1024 * 1024;
const maxReadCalls = 2048;
const longEdge = 1400;
let pdfium: ReturnType<typeof init> | undefined;

async function render({ handle, size, page: requested }: PreviewJob): Promise<PreviewImage> {
  const pdf = await (pdfium ??= readFile(require.resolve('@embedpdf/pdfium/pdfium.wasm')).then(async wasmBinary => {
    const wrapped = await init({ wasmBinary });
    wrapped.PDFiumExt_Init();
    return wrapped;
  }));
  const before = await handle.stat({ bigint: true });
  if (before.size !== BigInt(size)) throw new Error('Preview source changed');
  const wasm = pdf.pdfium as typeof pdf.pdfium & { HEAPU8: Uint8Array };
  const memory = wasm.wasmExports;
  let readBytes = 0;
  let calls = 0;
  let readFailed = false;
  const read = wasm.addFunction((_param: number, offset: number, destination: number, length: number) => {
    offset >>>= 0;
    destination >>>= 0;
    length >>>= 0;
    try {
      const heap = wasm.HEAPU8.subarray(destination, destination + length);
      if (offset + length > size || heap.length !== length || ++calls > maxReadCalls || readBytes + length > maxReadBytes) {
        throw new Error('Preview file read exceeds its bounds');
      }
      for (let done = 0; done < length;) {
        const count = readSync(handle.fd, heap, done, length - done, offset + done);
        if (!count) throw new Error('Short PDF read');
        done += count;
      }
      readBytes += length;
      return 1;
    } catch {
      readFailed = true;
      return 0;
    }
  }, 'iiiii');
  const access = memory.malloc(12);
  let document = 0;
  let page = 0;
  let bitmap = 0;
  try {
    if (!access) throw new Error('Could not allocate PDF file access');
    new Uint32Array(wasm.HEAPU8.buffer, access, 3).set([size, read, 0]);
    document = pdf.FPDF_LoadCustomDocument(access, '');
    if (!document || readFailed) throw new Error('Could not open PDF preview');
    const pageCount = pdf.FPDF_GetPageCount(document);
    if (pageCount < 1) throw new Error('PDF has no pages');
    const pageNumber = Math.min(requested, pageCount);
    page = pdf.FPDF_LoadPage(document, pageNumber - 1);
    if (!page || readFailed) throw new Error('Could not open preview page');
    const rawWidth = pdf.FPDF_GetPageWidthF(page);
    const rawHeight = pdf.FPDF_GetPageHeightF(page);
    // Match the orientation and pixel order of the in-memory PDFGPU engine.
    const rotation = pdf.EPDF_GetPageRotationByIndex(document, pageNumber - 1);
    const rotated = rotation === 90 || rotation === 270;
    const widthPoints = rotated ? rawHeight : rawWidth;
    const heightPoints = rotated ? rawWidth : rawHeight;
    const scale = longEdge / Math.max(widthPoints, heightPoints);
    if (!Number.isFinite(scale) || scale <= 0 || widthPoints <= 0 || heightPoints <= 0) throw new Error('Invalid preview dimensions');
    const width = Math.min(longEdge, Math.max(1, Math.ceil(widthPoints * scale)));
    const height = Math.min(longEdge, Math.max(1, Math.ceil(heightPoints * scale)));
    bitmap = pdf.FPDFBitmap_Create(width, height, 1);
    if (!bitmap) throw new Error('Could not allocate preview bitmap');
    pdf.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    pdf.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, rotation / 90, 0x10);
    if (readFailed) throw new Error('Incomplete PDF preview');
    const address = pdf.FPDFBitmap_GetBuffer(bitmap);
    const stride = pdf.FPDFBitmap_GetStride(bitmap);
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) {
      const start = address + row * stride;
      rgba.set(wasm.HEAPU8.subarray(start, start + width * 4), row * width * 4);
    }
    const canvas = createCanvas(width, height);
    canvas.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
    const jpeg = await canvas.encode('jpeg', 85);
    const after = await handle.stat({ bigint: true });
    if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new Error('Preview source changed');
    }
    if (jpeg.length > 1024 * 1024) throw new Error('Preview image is too large');
    return { jpeg: Uint8Array.from(jpeg), page: pageNumber, pageCount, width, height, widthPoints, heightPoints };
  } finally {
    if (bitmap) pdf.FPDFBitmap_Destroy(bitmap);
    if (page) pdf.FPDF_ClosePage(page);
    if (document) pdf.FPDF_CloseDocument(document);
    if (access) memory.free(access);
    wasm.removeFunction(read);
  }
}

const port = parentPort;
if (!port) throw new Error('The PDF preview renderer requires a worker');
port.on('message', async (job: PreviewJob) => {
  let result: PreviewImage | undefined;
  try {
    result = await render(job);
  } catch {
    // A failed preview leaves the normal viewer load available.
  } finally {
    await job.handle.close().catch(() => undefined);
  }
  if (result) port.postMessage(result, [result.jpeg.buffer]);
  else port.postMessage(null);
});
