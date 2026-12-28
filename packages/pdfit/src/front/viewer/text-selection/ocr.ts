import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import workerPath from 'tesseract.js/dist/worker.min.js?url&no-inline';
import corePath from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url&no-inline';
import { VIEWER_OCR_MODELS_PATH } from '../../../common/ocr/modelAssets.js';
import { buildOcrRuns } from './ocrLayout.js';
import { ocrImage } from './ocrImage.js';

/** Reuse the loaded worker across pages of this document. */
export class SelectionOcr {
  private worker?: Promise<Worker>;
  private readonly lifetime = new AbortController();

  async read(canvas: HTMLCanvasElement, pageWidth: number, pageHeight: number, signal: AbortSignal) {
    const taskSignal = AbortSignal.any([signal, this.lifetime.signal]);
    taskSignal.throwIfAborted();
    const generation = this.worker ??= this.create().catch((error) => {
      if (this.worker === generation) this.worker = undefined;
      throw error;
    });
    // Startup may be shared with the next page. Only terminate an executing recognition job.
    const [worker, image] = await this.untilAborted(Promise.all([generation, ocrImage(canvas, taskSignal)]), taskSignal);
    taskSignal.throwIfAborted();
    const cancel = () => this.release(generation);
    taskSignal.addEventListener('abort', cancel, { once: true });
    try {
      // The browser loader accepts byte arrays, but ImageLike only declares Node's Buffer.
      const { data } = await this.untilAborted(worker.recognize(image as Buffer, {}, { blocks: true }), taskSignal);
      taskSignal.throwIfAborted();
      return buildOcrRuns(data.blocks ?? [], pageWidth / canvas.width, pageHeight / canvas.height);
    } finally {
      taskSignal.removeEventListener('abort', cancel);
    }
  }

  dispose() {
    this.lifetime.abort();
    if (this.worker) this.release(this.worker);
  }

  private release(generation: Promise<Worker>) {
    if (this.worker !== generation) return;
    this.worker = undefined;
    void generation.then((worker) => worker.terminate()).catch(() => {});
  }

  private async untilAborted<T>(work: Promise<T>, signal: AbortSignal) {
    signal.throwIfAborted();
    let abort = () => {};
    const aborted = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });
    try {
      return await Promise.race([aborted, work]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  private async create() {
    this.lifetime.signal.throwIfAborted();
    let rejectStartup: (error: unknown) => void = () => {};
    const startupFailure = new Promise<never>((_, reject) => { rejectStartup = reject; });
    const worker = await Promise.race([startupFailure, createWorker(['kor', 'eng'], OEM.LSTM_ONLY, {
      workerPath, corePath, langPath: VIEWER_OCR_MODELS_PATH, workerBlobURL: false, cacheMethod: 'none', errorHandler: (error) => rejectStartup(error),
    })]);
    rejectStartup = () => {};
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
    return worker;
  }
}
