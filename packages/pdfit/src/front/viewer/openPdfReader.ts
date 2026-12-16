import type { PdfJsModule } from '../pdfjs.js';

// Only the active viewer owns the Blob. No URL registry survives a book or account switch.
export function openPdfReader(api: Pick<PdfJsModule, 'getDocument' | 'PDFDataRangeTransport'>,
  source: string | Blob, rangeChunkSize = 64 * 1024) {
  const options = { rangeChunkSize, disableStream: true, disableAutoFetch: true };
  if (typeof source === 'string') return api.getDocument({ ...options, url: source });

  const range = new class extends api.PDFDataRangeTransport {
    private stopped = false;

    override requestDataRange(begin: number, end: number) {
      if (this.stopped) return;
      void (source as Blob).slice(begin, end).arrayBuffer().then(bytes => {
        if (!this.stopped) this.onDataRange(begin, new Uint8Array(bytes));
      }).catch(() => {
        // PDF.js has no range error callback. Close pending reads on storage failure.
        if (!this.stopped) void task.destroy().catch(() => {});
      });
    }

    override abort() { this.stopped = true; }
  }(source.size, null, true);
  const task = api.getDocument({ ...options, range });
  return task;
}
