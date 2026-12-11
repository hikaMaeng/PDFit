import type { PdfDocumentEngine } from '@pdfgpu/core';

type PdfCacheSource = 'memory' | 'disk' | 'miss';

export class DocumentLoadSource {
  private source: PdfCacheSource | null = null;
  private readonly listeners = new Set<() => void>();

  getSource = () => this.source;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  clear(): void {
    this.setSource(null);
  }

  observeOpen(engine: PdfDocumentEngine, url: string, signal: AbortSignal): void {
    const open = engine.open.bind(engine);
    engine.open = async (source, onProgress) => {
      if (source !== url) return open(source, onProgress);

      // Read the header from the body PDFium opens, including after an edit.
      // A browser-cached body could carry the header from a previous open.
      const response = await fetch(url, { cache: 'no-store', signal });
      if (!response.ok) throw Object.assign(new Error(`failed to fetch document: ${response.status}`), { status: response.status });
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
      const bytes = await body.arrayBuffer();
      signal.throwIfAborted();
      const manifest = await open(bytes, onProgress);
      signal.throwIfAborted();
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
