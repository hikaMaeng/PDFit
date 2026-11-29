import { Worker } from 'node:worker_threads';
import type { PdfPageEditChange, PdfPageEditErrorCode } from '../../common/protocol/pdf-page-edit/index.js';
import type { PdfPageEditInput, PdfPageEditResult } from './editPdfPage.worker.js';

export class PdfPageEditError extends Error {
  constructor(readonly code: PdfPageEditErrorCode) { super(code); }
}

export async function editPdfPage(read: () => Promise<Uint8Array>, input: PdfPageEditInput, save: (bytes: Uint8Array, change: PdfPageEditChange) => Promise<string>): Promise<string> {
  // A rewrite can hold the source and output in memory at the same time.
  if (running) throw new PdfPageEditError('busy');
  running = true;
  try {
    const source = await read();
    const result = await new Promise<PdfPageEditResult>((resolve, reject) => {
      const worker = new Worker(new URL('./editPdfPage.worker.js', import.meta.url), {
        resourceLimits: { maxOldGenerationSizeMb: 384 },
      });
      const timer = setTimeout(() => {
        void worker.terminate();
        reject(new Error('PDF page edit timed out.'));
      }, 120_000);
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => { clearTimeout(timer); reject(new Error(`PDF page edit worker exited (${code}).`)); });
      worker.postMessage({ source, input }, [source.buffer as ArrayBuffer]);
    });
    if ('error' in result) throw new PdfPageEditError(result.error);
    return await save(result.bytes, result.change);
  } finally {
    running = false;
  }
}

let running = false;
