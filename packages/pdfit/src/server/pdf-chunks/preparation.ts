import type { ChunkProgress, PdfChunkRange } from '../../common/protocol/pdfChunks.js';

type Outcome = 'ready' | 'unsupported' | 'failed' | 'conflict';
type Watcher = (progress: ChunkProgress) => void;

/** One live ticket per extraction, including readers joining an upload or repair. */
export class ChunkPreparation {
  private progress: ChunkProgress = { stage: 'queued' };
  private readonly watchers = new Set<Watcher>();
  private resolve!: (outcome: Outcome) => void;
  private readonly done = new Promise<Outcome>(resolve => { this.resolve = resolve; });
  private timer?: NodeJS.Timeout;
  private sample?: () => void;

  private report(progress: ChunkProgress) {
    this.progress = progress;
    for (const watch of this.watchers) watch(progress);
  }

  inspect() { this.report({ stage: 'inspecting' }); }

  split(missing: PdfChunkRange[], total: number, pages: number) {
    const counter = new Int32Array(new SharedArrayBuffer(4));
    let last = -1;
    this.sample = () => {
      const count = Atomics.load(counter, 0);
      if (count === last) return;
      last = count;
      const range = missing[count];
      this.report({ stage: range ? 'splitting' : 'publishing', pages, total,
        completed: total - missing.length + count, start: range?.start ?? 1, end: range?.end ?? pages });
    };
    this.sample();
    this.startSampling();
    return counter;
  }

  private startSampling() {
    if (this.watchers.size && this.sample && !this.timer) this.timer = setInterval(this.sample, 100);
  }

  publishing() {
    this.sample?.();
    this.sample = undefined;
    clearInterval(this.timer);
  }

  finish(outcome: Outcome) {
    clearInterval(this.timer);
    this.resolve(outcome);
  }

  async wait(watch: Watcher, signal: AbortSignal) {
    signal.throwIfAborted();
    watch(this.progress);
    this.watchers.add(watch);
    this.startSampling();
    let abort: () => void;
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });
    try { return await Promise.race([this.done, stopped]); }
    finally {
      signal.removeEventListener('abort', abort!);
      this.watchers.delete(watch);
      if (!this.watchers.size) { clearInterval(this.timer); this.timer = undefined; }
    }
  }
}
