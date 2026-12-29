import type { PdfDocumentEngine, PdfGpuViewerController, PdfRasterProvider, PdfRasterResult } from '@pdfgpu/core';
import { findPdfChunk, type PdfChunkManifest } from '../../../common/protocol/pdfChunks.js';
import { spreadRowPages } from '../spreadPairing.js';
import { chunkError, fetchChunk, rippleLimit } from './http.js';
import { RippleDownloads } from './ripple.js';
import { ChunkWorkers, chunkWorkerLimit } from './workers.js';

export { fetchChunkManifest } from './http.js';

type Preview = Parameters<PdfRasterProvider['renderPreview']>[0];
type Tile = Parameters<PdfRasterProvider['renderTile']>[0];

interface Options {
  url: string;
  manifest: PdfChunkManifest;
  initialPage?: number | null;
  onConflict(): void;
  onError(error: unknown): void;
  blobs?: readonly Blob[];
}

/** Remote chunk transport, local PDFium rendering. The webapi scheduler gives
 * raster requests cancellation signals when the viewport moves. */
export class ChunkPdfProvider implements PdfRasterProvider {
  readonly kind = 'webapi';
  readonly queueDepth = Math.max(2, chunkWorkerLimit());
  private readonly ready = new Set<() => void>();
  private readonly downloads: RippleDownloads;
  private readonly workers: ChunkWorkers;
  private readonly disconnect: (() => void)[] = [];
  private readonly failedPreviews = new Map<number, Error>();
  private visiblePages: readonly number[];
  private disposed = false;

  constructor(private readonly options: Options, createEngine?: () => Promise<PdfDocumentEngine>) {
    const { manifest, url } = options;
    this.downloads = new RippleDownloads({
      chunks: manifest.chunks,
      limit: rippleLimit(manifest),
      download: (id, signal, urgent) => options.blobs
        ? Promise.resolve(options.blobs[id - 1]) : fetchChunk(url, manifest, id, signal, urgent),
      received: (id, blob) => {
        this.workers.prepare(id, blob);
        this.ready.forEach(listener => listener());
      },
      moved: center => {
        for (const id of [center, center - 1, center + 1]) {
          const blob = this.downloads.received(id);
          if (blob) this.workers.prepare(id, blob);
        }
      },
      failed: error => this.fail(error),
    });
    this.workers = new ChunkWorkers(manifest, () => this.downloads.center, id => this.downloads.isVisible(id), createEngine);
    const initial = this.page(options.initialPage);
    this.visiblePages = [initial - 1];
    this.downloads.observe(initial, [], true);
  }

  canPrefetchPage(pageIndex: number) {
    const { id } = findPdfChunk(this.options.manifest.chunks, pageIndex + 1);
    return !!this.downloads.received(id) && this.workers.canPrefetch(id);
  }

  subscribePrefetchReady(listener: () => void) {
    this.ready.add(listener);
    return () => { this.ready.delete(listener); };
  }

  private page(value?: number | null) {
    return Math.max(1, Math.min(this.options.manifest.pageCount, Math.trunc(value || 1)));
  }

  private fail(error: unknown) {
    if (this.disposed) return;
    this.dispose();
    const { status, code } = error as { status?: number; code?: string };
    if (status === 409 && code !== 'ACCOUNT_MISMATCH') this.options.onConflict();
    else this.options.onError(error);
  }

  attach(controller: PdfGpuViewerController, initialPage?: number | null) {
    if (this.disposed || this.disconnect.length) return;
    const page = this.page(initialPage ?? this.options.initialPage);
    const { viewMode, spreadPairing } = controller.getState();
    const spread = viewMode === 'spread' ? spreadRowPages(page, this.options.manifest.pageCount, spreadPairing) : [];
    this.visiblePages = spread.length ? spread.map(n => n - 1) : [page - 1];
    this.downloads.observe(page, spread, true);
    this.disconnect.push(controller.subscribe(state => {
      if (!state.pageCount || !state.activePage) return;
      this.visiblePages = state.visiblePages;
      // PDFGPU keeps failed preview keys for the lifetime of the document.
      // Report the error only if the user actually reaches that preview.
      if (this.failedPreviews.size) {
        for (const index of this.visiblePages) {
          const failure = this.failedPreviews.get(index);
          if (failure) return this.fail(failure);
        }
      }
      this.downloads.observe(state.activePage, state.visiblePages.map(index => index + 1));
    }));
    this.disconnect.push(controller.subscribePresentedFrame(frame => {
      if (frame.paintedPageIndices.length) this.downloads.firstPaint();
    }));
  }

  async open() {
    if (this.disposed) throw new DOMException('Document closed', 'AbortError');
    const { pageCount, pages } = this.options.manifest;
    return { pageCount, pages };
  }

  async textPage(pageIndex: number, signal?: AbortSignal) {
    if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= this.options.manifest.pageCount) {
      throw new RangeError('Invalid PDF page index');
    }
    const { id, start } = findPdfChunk(this.options.manifest.chunks, pageIndex + 1);
    const blob = await this.downloads.wait(id, signal);
    return { id, blob, pageIndex: pageIndex + 1 - start };
  }

  private async draw(request: Preview | Tile, method: 'renderPreview' | 'renderTile' | 'renderRegion'): Promise<PdfRasterResult> {
    const { pageIndex, signal } = request;
    const local = await this.textPage(pageIndex, signal);
    const { id } = local;
    try {
      const raster = await this.workers.draw(id, local.blob, signal, engine => {
        const task = { ...request, pageIndex: local.pageIndex };
        if (method === 'renderPreview') return engine.renderPreview(task);
        if (method === 'renderRegion' && engine.renderRegion) return engine.renderRegion(task as Tile);
        return engine.renderTile(task as Tile);
      });
      if (method === 'renderPreview') this.failedPreviews.delete(pageIndex);
      return { ...raster, pageIndex };
    } catch (error) {
      if (!signal?.aborted && !this.disposed) {
        const failure = Object.assign(chunkError(422, 'render'), { cause: error });
        if (this.visiblePages.includes(pageIndex)) this.fail(failure);
        else if (method === 'renderPreview') this.failedPreviews.set(pageIndex, failure);
      }
      throw error;
    }
  }

  renderPreview(request: Preview) { return this.draw(request, 'renderPreview'); }
  renderTile(request: Tile) { return this.draw(request, 'renderTile'); }
  renderRegion(request: Tile) { return this.draw(request, 'renderRegion'); }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.ready.clear();
    this.failedPreviews.clear();
    this.disconnect.splice(0).forEach(stop => stop());
    this.downloads.dispose();
    this.workers.dispose();
  }
}
