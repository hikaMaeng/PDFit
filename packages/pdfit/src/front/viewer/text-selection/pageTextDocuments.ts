import type { PDFDocumentLoadingTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { openPdfReader } from '../openPdfReader.js';

interface TextChunkSource {
  textPage(pageIndex: number, signal: AbortSignal): Promise<{ blob: Blob; pageIndex: number }>;
}

// PageTextModel reads one page at a time. Keep both sides of a boundary spread
// open, and release the older PDF.js worker when a third chunk is requested.
export class PageTextDocuments {
  private readonly tasks = new Map<string | Blob, PDFDocumentLoadingTask>();
  private closed = false;

  constructor(private readonly source: string | Blob | TextChunkSource) {}

  async locate(pageIndex: number, signal: AbortSignal) {
    this.check(signal);
    if (typeof this.source === 'object' && 'textPage' in this.source) {
      const local = await this.source.textPage(pageIndex, signal);
      this.check(signal);
      return { source: local.blob, number: local.pageIndex + 1 };
    }
    return { source: this.source, number: pageIndex + 1 };
  }

  async page(api: Parameters<typeof openPdfReader>[0], location: { source: string | Blob; number: number }, signal: AbortSignal) {
    this.check(signal);
    const { source, number } = location;
    const task = this.tasks.get(source) ?? openPdfReader(api, source);
    this.tasks.delete(source);
    this.tasks.set(source, task);
    const oldest = this.tasks.keys().next().value;
    if (this.tasks.size > 2 && oldest !== undefined) {
      void this.tasks.get(oldest)?.destroy().catch(() => {});
      this.tasks.delete(oldest);
    }
    const document = await task.promise;
    this.check(signal);
    const page = await document.getPage(number);
    this.check(signal);
    return page;
  }

  check(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.closed) throw new DOMException('Document closed', 'AbortError');
  }

  dispose() {
    this.closed = true;
    for (const task of this.tasks.values()) void task.destroy().catch(() => {});
    this.tasks.clear();
  }
}
