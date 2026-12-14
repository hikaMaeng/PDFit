import type { FileHandle } from 'node:fs/promises';
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { DocumentInitParameters } from 'pdfjs-dist/types/src/display/api.js';

type PdfJs = Pick<typeof import('pdfjs-dist/legacy/build/pdf.mjs'), 'getDocument' | 'PDFDataRangeTransport'>;
type RangeFile = Pick<FileHandle, 'stat' | 'read' | 'close'>;
type Range = { begin: number; end: number };
const MAX_ACTIVE_READS = 2;

/** Own one file descriptor for the lifetime of a PDF.js document. */
export async function withPdfFileRanges<T>(
  api: PdfJs, file: RangeFile, options: Omit<DocumentInitParameters, 'data' | 'url' | 'range'>,
  use: (document: PDFDocumentProxy) => Promise<T>, signal?: AbortSignal,
): Promise<T> {
  let loading: ReturnType<PdfJs['getDocument']> | undefined;
  let onAbort: (() => void) | undefined;
  const queue: Range[] = [];
  let stopped = false;
  const stop = () => {
    stopped = true;
    queue.length = 0;
  };

  try {
    signal?.throwIfAborted();
    const stat = await file.stat();
    const { size } = stat;
    if (!stat.isFile() || !Number.isSafeInteger(size) || size <= 0) throw new Error('Invalid PDF range source.');
    signal?.throwIfAborted();

    let rejectFailure!: (error: unknown) => void;
    const failure = new Promise<never>((_, reject) => { rejectFailure = reject; });
    const fail = (error: unknown) => {
      if (stopped) return;
      stop();
      rejectFailure(error);
    };
    onAbort = () => fail(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });

    let active = 0;
    const transport = new class extends api.PDFDataRangeTransport {
      override requestDataRange(begin: number, end: number) {
        if (stopped) return;
        if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || end <= begin || end > size) {
          fail(new RangeError('PDF.js requested a range outside the file.'));
          return;
        }
        queue.push({ begin, end });
        pump();
      }

      override abort() { stop(); }
    }(size, null, true);

    async function readRange({ begin, end }: Range): Promise<void> {
      const bytes = new Uint8Array(end - begin);
      let offset = 0;
      while (!stopped && offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, begin + offset);
        if (bytesRead === 0) throw new Error('PDF ended while reading a requested range.');
        offset += bytesRead;
      }
      if (!stopped) transport.onDataRange(begin, bytes);
    }

    function pump() {
      while (!stopped && active < MAX_ACTIVE_READS && queue.length) {
        const range = queue.shift()!;
        active += 1;
        void readRange(range).catch(fail).finally(() => {
          active -= 1;
          pump();
        });
      }
    }

    loading = api.getDocument({ ...options, range: transport });
    // PDFDataRangeTransport has no error callback. Reject the owning operation so
    // a failed read cannot leave PDF.js waiting for bytes that will never arrive.
    return await Promise.race([loading.promise.then(use), failure]);
  } finally {
    stop();
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    await Promise.all([loading?.destroy().catch(() => undefined), file.close().catch(() => undefined)]);
  }
}
