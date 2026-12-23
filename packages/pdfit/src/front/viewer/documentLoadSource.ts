import type { PdfDocumentEngine } from '@pdfgpu/core';
import { openPdfWithRetry } from './pdfOpenRetry.js';

type PdfCacheSource = 'memory' | 'disk' | 'miss';

export class DocumentLoadSource {
  private opened?: { url: string; blob: Blob };

  pdfSource(url: string): Blob | string {
    return this.opened?.url === url ? this.opened.blob : url;
  }

  private source: PdfCacheSource | null = null;
  private readonly listeners = new Set<() => void>();

  getSource = () => this.source;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  clear(): void {
    this.opened = undefined;
    this.setSource(null);
  }

  observeOpen(engine: PdfDocumentEngine, url: string, signal: AbortSignal): void {
    const open = engine.open.bind(engine);
    engine.open = async (source, onProgress) => {
      if (source !== url) return open(source, onProgress);

      // Revalidate the bytes even when this URL was opened before a page edit.
      const response = await openPdfWithRetry(async () => {
        const reply = await fetch(url, { cache: 'no-cache', signal });
        if (reply.ok) return reply;
        const retryAfter = reply.headers.get('Retry-After');
        const retryAfterMs = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : undefined;
        await reply.body?.cancel().catch(() => undefined);
        throw Object.assign(new Error(`failed to fetch document: ${reply.status}`), { status: reply.status, retryAfterMs });
      }, signal);
      const tier = response.headers.get('X-Pdfit-Cache');
      const totalBytes = Number(response.headers.get('Content-Length'));
      let body = response;
      if (response.body && onProgress && totalBytes > 0) {
        let loadedBytes = 0;
        const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            loadedBytes += chunk.byteLength;
            onProgress({ loadedBytes, totalBytes, ratio: Math.min(1, loadedBytes / totalBytes) });
            controller.enqueue(chunk);
          },
        }));
        body = new Response(stream);
      }
      // PDFGPU transfers its ArrayBuffer to a worker. Keep an immutable
      // snapshot so PDF.js can still request slices of this exact revision.
      const blob = await body.blob();
      signal.throwIfAborted();
      const bytes = await blob.arrayBuffer();
      signal.throwIfAborted();
      const manifest = await open(bytes, onProgress);
      signal.throwIfAborted();
      this.opened = { url, blob };
      signal.addEventListener('abort', () => {
        if (this.opened?.blob === blob) this.clear();
      }, { once: true });
      this.setSource(tier === 'memory' || tier === 'disk' || tier === 'miss' ? tier : null);
      return manifest;
    };
  }

  private setSource(source: PdfCacheSource | null): void {
    if (source === this.source) return;
    this.source = source;
    this.listeners.forEach((listener) => listener());
  }
}
