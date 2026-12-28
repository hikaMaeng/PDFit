import type { PdfDocumentEngine } from '@pdfgpu/core';
import type { PdfChunkRange } from '../../common/protocol/pdfChunks.js';
import type { ChunkState, ChunkUpdate } from './chunks/ripple.js';
import { openPdfWithRetry } from './pdfOpenRetry.js';

type PdfCacheSource = 'memory' | 'disk' | 'miss';

type ProgressListener = NonNullable<Parameters<PdfDocumentEngine['open']>[1]>;
type Progress = Parameters<ProgressListener>[0];
type Download = { blob: Blob; tier: string | null };

export class DocumentLoadSource {
  private opened?: { url: string; blob: Blob };
  private pending?: { url: string; signal: AbortSignal; result: Promise<Download>; latest?: Progress; listener?: ProgressListener };

  pdfSource(url: string): Blob | string {
    return this.opened?.url === url ? this.opened.blob : url;
  }

  private source: PdfCacheSource | null = null;
  private chunks?: { loaded: number; total: number };
  private blocks: (PdfChunkRange & { state: ChunkState })[] = [];
  private chunkVersion = 0;
  private readonly listeners = new Set<() => void>();

  // Use the same 34 download steps as PDFGPU until its controller takes over.
  getDownloadProgress = () => Math.round((this.pending?.latest?.ratio ?? 0) * 34);
  getSource = () => this.source;
  getChunkProgress = () => this.chunks;
  getChunkVersion = () => this.chunkVersion;
  get chunkBlocks(): readonly (PdfChunkRange & { state: ChunkState })[] { return this.blocks; }

  beginChunks(ranges: readonly PdfChunkRange[]): ChunkUpdate {
    const blocks = ranges.map(range => ({ ...range, state: 'pending' as ChunkState }));
    this.blocks = blocks;
    this.chunks = { loaded: 0, total: blocks.length };
    this.source = null;
    this.chunkVersion++;
    this.listeners.forEach(listener => listener());
    return (id, state) => {
      // The manifest validates consecutive, one-based IDs. Ignore a retired provider.
      if (this.blocks !== blocks || !this.chunks) return;
      const block = blocks[id - 1];
      if (block.state === state || block.state === 'received') return;
      block.state = state;
      if (state === 'received') this.chunks = { loaded: this.chunks.loaded + 1, total: blocks.length };
      this.chunkVersion++;
      this.listeners.forEach(listener => listener());
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  clear(): void {
    this.clearPending();
    this.opened = undefined;
    this.setSource(null);
  }

  private request(url: string, signal: AbortSignal) {
    return openPdfWithRetry(async () => {
      const reply = await fetch(url, { cache: 'no-cache', signal });
      if (reply.ok) return reply;
      const retryAfter = reply.headers.get('Retry-After');
      const retryAfterMs = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : undefined;
      if (reply.status === 409) {
        const body = await reply.json().catch(() => ({}));
        if (body?.code === 'ACCOUNT_MISMATCH' || body?.error === 'ACCOUNT_MISMATCH') {
          throw Object.assign(new Error('Account changed'), { status: 409, code: 'ACCOUNT_MISMATCH' });
        }
      }
      await reply.body?.cancel().catch(() => undefined);
      throw Object.assign(new Error(`failed to fetch document: ${reply.status}`), { status: reply.status, retryAfterMs });
    }, signal);
  }

  private async download(url: string, signal: AbortSignal, onProgress?: ProgressListener): Promise<Download> {
    const response = await this.request(url, signal);
    signal.throwIfAborted();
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
    return { blob, tier };
  }

  private clearPending() {
    if (!this.pending) return;
    this.pending = undefined;
    this.listeners.forEach(listener => listener());
  }

  /** Read the body while the GPU starts. Pass the last byte count to the engine on attachment. */
  start(url: string, signal: AbortSignal): void {
    if (signal.aborted || (this.pending?.signal === signal && this.pending.url === url)) return;
    this.clearPending();
    const result = this.download(url, signal, progress => {
      const pending = this.pending;
      if (pending?.result !== result || signal.aborted) return;
      const previous = this.getDownloadProgress();
      pending.latest = progress;
      pending.listener?.(progress);
      if (previous !== this.getDownloadProgress()) this.listeners.forEach(listener => listener());
    });
    // Initialization may still be running when the request fails.
    void result.catch(() => undefined);
    this.pending = { url, signal, result };
    signal.addEventListener('abort', () => {
      if (this.pending?.result === result) this.clearPending();
    }, { once: true });
  }

  observeOpen(engine: PdfDocumentEngine, url: string, signal: AbortSignal): void {
    const open = engine.open.bind(engine);
    engine.open = async (source, onProgress) => {
      if (source !== url) return open(source, onProgress);

      // Revalidate the bytes even when this URL was opened before a page edit.
      signal.throwIfAborted();
      const pending = this.pending;
      let download: Download;
      if (pending?.signal === signal && pending.url === url) {
        pending.listener = onProgress;
        if (pending.latest) onProgress?.(pending.latest);
        try {
          download = await pending.result;
        } finally {
          if (this.pending === pending) this.clearPending();
        }
      } else {
        download = await this.download(url, signal, onProgress);
      }
      signal.throwIfAborted();
      const { blob, tier } = download;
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
    if (source === this.source && !this.chunks) return;
    if (this.chunks) {
      this.chunks = undefined;
      this.blocks = [];
      this.chunkVersion++;
    }
    this.source = source;
    this.listeners.forEach((listener) => listener());
  }
}
