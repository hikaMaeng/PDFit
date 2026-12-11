import type { FileHandle } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';

export const PDF_PREVIEW_MIN_BYTES = 32 * 1024 * 1024;

export interface PreviewJob {
  handle: FileHandle;
  size: number;
  page: number;
}

export interface PreviewImage {
  jpeg: Uint8Array<ArrayBuffer>;
  page: number;
  pageCount: number;
  width: number;
  height: number;
  widthPoints: number;
  heightPoints: number;
}

/** One active open/render for the Free process, including workers still shutting down. */
export function createPdfPreviewRenderer() {
  let worker: Worker | undefined;
  let busy = false;

  function getWorker() {
    if (worker) return worker;
    const started = new Worker(new URL('./worker.js', import.meta.url));
    started.on('error', () => undefined);
    started.once('exit', () => { if (worker === started) worker = undefined; });
    worker = started;
    return started;
  }

  return async (open: () => Promise<PreviewJob | null>, signal: AbortSignal): Promise<PreviewImage | null> => {
    if (busy || signal.aborted) return null;
    busy = true;
    let handle: FileHandle | undefined;
    try {
      const job = await open();
      if (!job) return null;
      handle = job.handle;
      if (signal.aborted || job.size < PDF_PREVIEW_MIN_BYTES || job.size > 0xffffffff) return null;

      const active = getWorker();
      active.ref();
      return await new Promise<PreviewImage | null>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          active.off('message', onMessage);
          active.off('exit', onExit);
          active.unref();
        };
        let timedOut = false;
        const onMessage = (result: PreviewImage | null) => {
          if (timedOut) return;
          cleanup();
          resolve(signal.aborted ? null : result);
        };
        const onExit = () => { cleanup(); resolve(null); };
        const timer = setTimeout(() => {
          timedOut = true;
          void active.terminate().catch(() => undefined);
        }, 4000);
        active.once('message', onMessage);
        active.once('exit', onExit);
        try {
          active.postMessage(job, [job.handle]);
          handle = undefined;
        } catch (error) {
          cleanup();
          reject(error);
        }
      });
    } finally {
      try { await handle?.close(); }
      finally { busy = false; }
    }
  };
}

export type PdfPreviewRenderer = ReturnType<typeof createPdfPreviewRenderer>;
