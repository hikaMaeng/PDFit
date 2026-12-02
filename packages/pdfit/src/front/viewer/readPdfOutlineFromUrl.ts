import { loadPdfJs } from '../pdfjs.js';
import { readPdfOutline, type PdfOutlineResult, type PdfOutlineSource } from '../../common/outlines/pdfOutline.js';
import type { BookstoreOutlineLookup, OutlineTextRow } from '../../common/outlines/bookstoreOutline.js';
import type { OutlineReadObserver } from '../../common/outlines/outlineProgress.js';

const OUTLINE_RANGE_CHUNK_SIZE = 256 * 1024;

/**
 * Reads the outline of the PDF at `url` with PDF.js range requests, for a viewer engine that
 * does not hold a PDF.js document (PDFGPU). Page text is fetched only when aligning a YES24 outline.
 * The temporary document is destroyed before returning.
 */
export async function readPdfOutlineFromUrl(url: string, lookup?: BookstoreOutlineLookup, signal?: AbortSignal,
  observer?: OutlineReadObserver, imported?: OutlineTextRow[]): Promise<PdfOutlineResult> {
  let task: { promise: Promise<unknown>; destroy(): Promise<void> } | null = null;
  let destroyed: Promise<void> | undefined;
  const destroyTask = () => destroyed ??= task?.destroy().catch(() => {}) ?? Promise.resolve();
  try {
    observer?.stage({ stage: 'openPdf', status: 'running' });
    const pdfjsLib = await loadPdfJs();
    signal?.throwIfAborted();
    task = pdfjsLib.getDocument({ url, rangeChunkSize: OUTLINE_RANGE_CHUNK_SIZE, disableAutoFetch: true, disableStream: true });
    signal?.addEventListener('abort', destroyTask, { once: true });
    const doc = await task.promise as PdfOutlineSource;
    signal?.throwIfAborted();
    observer?.stage({ stage: 'openPdf', status: 'done' });
    const result = await readPdfOutline(doc, lookup, signal, observer, imported);
    if (result.status === 'ok') observer?.preview({ ...result, source: result.source ?? 'pdf' });
    return result;
  } catch {
    return { status: 'failed', reason: 'error' };
  } finally {
    signal?.removeEventListener('abort', destroyTask);
    await destroyTask();
  }
}
