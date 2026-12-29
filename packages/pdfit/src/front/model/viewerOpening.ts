import type { ChunkProgress } from '../../common/protocol/pdfChunks.js';

export class ViewerOpeningModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private nextPage = 1;
  private painted: readonly number[] = [];
  status: 'opening' | 'ready' | 'error' = 'opening';
  private progress?: ChunkProgress;
  private readonly progressListeners = new Set<() => void>();
  getProgress = () => this.progress;
  subscribeProgress = (listener: () => void) => {
    this.progressListeners.add(listener);
    return () => { this.progressListeners.delete(listener); };
  };

  get page() { return this.nextPage; }
  get locked() { return this.status !== 'ready'; }
  get paintedPages() { return this.painted; }
  isPainted(index: number) { return this.painted.includes(index); }

  getSnapshot = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private emit() {
    this.version++;
    this.listeners.forEach(listener => listener());
  }

  navigate(page: number) {
    if (!Number.isSafeInteger(page) || page < 1 || page === this.nextPage) return;
    this.nextPage = page;
    this.emit();
  }

  preparing = (progress?: ChunkProgress) => {
    this.progress = progress;
    this.progressListeners.forEach(listener => listener());
  };

  reset() {
    this.preparing();
    this.painted = [];
    this.status = 'opening';
    this.emit();
  }

  showChunks() {
    this.preparing();
    this.status = 'ready';
    this.emit();
  }

  presented(indices: readonly number[]) {
    if (this.locked || (this.painted.length === indices.length &&
      indices.every((index, i) => index === this.painted[i]))) return;
    this.painted = indices;
    this.emit();
  }

  fail() {
    this.preparing();
    this.status = 'error';
    this.emit();
  }
}
