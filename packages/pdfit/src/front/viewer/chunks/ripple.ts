import { findPdfChunk, type PdfChunkRange } from '../../../common/protocol/pdfChunks.js';

/** Nearest first, with no gaps when we reach the start or end of the book. */
export function* rippleOrder(center: number, count: number) {
  for (let step = 1; center - step >= 1 || center + step <= count; step++) {
    if (center - step >= 1) yield center - step;
    if (center + step <= count) yield center + step;
  }
}

export type ChunkState = 'pending' | 'loading' | 'received' | 'failed';
export type ChunkUpdate = (id: number, state: Exclude<ChunkState, 'pending'>) => void;

interface Options {
  chunks: readonly PdfChunkRange[];
  limit: number;
  download(id: number, signal: AbortSignal, urgent: boolean): Promise<Blob>;
  received(id: number, data: Blob): void;
  moved?(center: number): void;
  failed(error: unknown): void;
  progress?: ChunkUpdate;
}

type Waiter = (blob?: Blob) => void;

/**
 * One loader per book revision. Only the loader owns network cancellation.
 * Aborting a raster or PDF.js request removes that waiter, never the transfer.
 * The Blob references (one per chunk) live until this document is disposed.
 */
export class RippleDownloads {
  private readonly abort = new AbortController();
  private readonly blobs = new Map<number, Blob>();
  private readonly running = new Set<number>();
  private readonly waiting = new Map<number, Set<Waiter>>();
  private foreground = false;
  private background = 0;
  private painted = false;
  private observed = '';
  private visible: number[] = [];
  private wave?: { order: Generator<number>; width: number; pending: number };
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: Options) {}

  received(id: number) { return this.blobs.get(id); }

  get center() { return this.visible[0]; }
  isVisible(id: number) { return this.visible.includes(id); }

  /** Debounce only changes of page/visible chunks, not load progress or zoom updates. */
  observe(page: number, visiblePages: readonly number[], immediate = false) {
    if (this.abort.signal.aborted) return;
    const ids = [...new Set([page, ...visiblePages].map(n => findPdfChunk(this.options.chunks, n).id))];
    const key = page + '/' + ids.join(',');
    if (key === this.observed && !immediate) return;
    this.observed = key;
    clearTimeout(this.timer);
    const confirm = () => {
      const changed = ids[0] !== this.center;
      if (changed) {
        this.wave = { order: rippleOrder(ids[0], this.options.chunks.length), width: 2, pending: 0 };
      }
      this.visible = ids;
      if (changed) this.options.moved?.(ids[0]);
      this.pump();
    };
    if (immediate) confirm();
    else this.timer = setTimeout(confirm, 100);
  }

  firstPaint() {
    if (this.painted) return;
    this.painted = true;
    this.pump();
  }

  private available(id: number) {
    return !this.blobs.has(id) && !this.running.has(id);
  }

  private pump() {
    const wave = this.wave;
    if (!wave || this.abort.signal.aborted) return;
    // Reserve a request for the destination. A second visible chunk (e.g. 20 + 21)
    // may use a free background slot even before either side has painted.
    for (const id of this.visible) {
      if (!this.available(id)) continue;
      if (!this.foreground) this.start(id, true, true);
      else if (this.background < this.options.limit) this.start(id, false, true);
    }
    if (!this.painted || !this.blobs.has(this.center) || wave.pending ||
        this.background + wave.width > this.options.limit) return;
    const stage: number[] = [];
    while (stage.length < wave.width) {
      const next = wave.order.next();
      if (next.done) break;
      if (this.available(next.value)) stage.push(next.value);
    }
    wave.pending = stage.length;
    for (const id of stage.sort((a, b) => a - b)) this.start(id, false, false);
  }

  private start(id: number, reserved: boolean, urgent: boolean) {
    const wave = this.wave!;
    this.running.add(id);
    this.options.progress?.(id, 'loading');
    if (reserved) this.foreground = true;
    else this.background++;
    const { signal } = this.abort;
    void this.options.download(id, signal, urgent).then(blob => {
      if (signal.aborted) return;
      this.blobs.set(id, blob);
      this.options.received(id, blob);
      this.waiting.get(id)?.forEach(resolve => resolve(blob));
      this.options.progress?.(id, 'received');
    }, error => {
      if (signal.aborted) return;
      this.options.progress?.(id, 'failed');
      const status = (error as { status?: number })?.status;
      // A background miss can be retried on demand. Access or revision loss is
      // terminal even when discovered by a request from an older wave.
      if (this.isVisible(id) || status === 202 || status === 401 || status === 403 || status === 404 || status === 409) {
        this.dispose();
        this.options.failed(error);
      }
    }).finally(() => {
      this.running.delete(id);
      if (reserved) this.foreground = false;
      else this.background--;
      // Advance once per complete stage. A discarded wave only frees capacity.
      if (!urgent && this.wave === wave && --wave.pending === 0) {
        wave.width = Math.min(this.options.limit, wave.width * 2);
      }
      this.pump();
    });
  }

  wait(id: number, signal?: AbortSignal): Promise<Blob> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.abort.signal.aborted) return Promise.reject(this.abort.signal.reason);
    const loaded = this.blobs.get(id);
    if (loaded) return Promise.resolve(loaded);
    return new Promise((resolve, reject) => {
      const waiters = this.waiting.get(id) ?? new Set<Waiter>();
      const finish = (blob?: Blob) => {
        signal?.removeEventListener('abort', cancel);
        waiters.delete(finish);
        if (!waiters.size) this.waiting.delete(id);
        if (blob) resolve(blob);
        else reject(signal?.reason ?? this.abort.signal.reason);
      };
      const cancel = () => finish();
      waiters.add(finish);
      this.waiting.set(id, waiters);
      signal?.addEventListener('abort', cancel, { once: true });
    });
  }

  dispose() {
    this.abort.abort();
    clearTimeout(this.timer);
    this.waiting.forEach(waiters => waiters.forEach(cancel => cancel()));
    this.blobs.clear();
  }
}
