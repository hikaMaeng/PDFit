import { Worker } from 'node:worker_threads';
import type { PdfPageEditChange, PdfPageEditErrorCode, PdfPageEditProgress } from '../../common/protocol/pdf-page-edit/index.js';
import type { EditedChunk, PdfPageEditInput, PdfPageEditResult } from './editPdfPage.worker.js';

export class PdfPageEditError extends Error {
  constructor(readonly code: PdfPageEditErrorCode) { super(code); }
}

// One worker per server. Only its loaded libraries survive a save, never a document or revision.
let warm: Worker | undefined;
let idle: NodeJS.Timeout | undefined;
let uses = 0;

function retire(worker: Worker) {
  if (warm !== worker) return;
  clearTimeout(idle);
  warm = undefined;
  void worker.terminate().catch(() => undefined);
}

function acquire() {
  clearTimeout(idle);
  if (warm) return warm;
  const worker = new Worker(new URL('./editPdfPage.worker.js', import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: 384 },
  });
  worker.once('error', () => retire(worker));
  worker.once('exit', () => retire(worker));
  uses = 0;
  warm = worker;
  return worker;
}

async function rewrite(worker: Worker, source: Uint8Array, input: PdfPageEditInput, chunk: boolean) {
  const size = source.byteLength;
  try {
    const result = await new Promise<PdfPageEditResult>((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error('PDF page edit timed out.')), 120_000);
      function cleanup() {
        clearTimeout(timer);
        worker.off('message', finish).off('error', fail).off('exit', exit);
      }
      function finish(result: PdfPageEditResult) { cleanup(); resolve(result); }
      function fail(error: Error) { cleanup(); reject(error); }
      function exit(code: number) { fail(new Error(`PDF page edit worker exited (${code}).`)); }
      worker.once('message', finish).once('error', fail).once('exit', exit);
      try { worker.postMessage({ source, input, chunk }, [source.buffer as ArrayBuffer]); }
      catch (error) { cleanup(); reject(error); }
    });
    // Bound retained parser caches and release large inputs promptly.
    if ('error' in result || ++uses >= 8 || Math.max(size, result.bytes.length) >= 32 * 1024 * 1024) retire(worker);
    else {
      worker.unref();
      idle = setTimeout(() => retire(worker), 30_000);
      idle.unref();
    }
    return result;
  } catch (error) {
    retire(worker);
    throw error;
  }
}

export async function editPdfPage<T>(read: () => Promise<Uint8Array>, input: PdfPageEditInput,
  save: (bytes: Uint8Array, change: PdfPageEditChange, chunks?: EditedChunk[]) => Promise<T>,
  progress?: PdfPageEditProgress, mode: 'document' | 'chunk' = 'document'): Promise<T> {
  // A rewrite can hold the source and output in memory at the same time.
  if (running) throw new PdfPageEditError('busy');
  running = true;
  try {
    progress?.('reading');
    // Load pdf-lib in parallel with the first read from the library volume.
    const worker = acquire();
    let source: Uint8Array;
    try { source = await read(); }
    catch (error) { retire(worker); throw error; }
    progress?.('editing');
    if (warm !== worker) throw new Error('PDF page edit worker stopped during startup.');
    worker.ref();
    const result = await rewrite(worker, source, input, mode === 'chunk');
    if ('error' in result) throw new PdfPageEditError(result.error);
    progress?.('writing');
    return await save(result.bytes, result.change, result.chunks);
  } finally {
    running = false;
  }
}

let running = false;
