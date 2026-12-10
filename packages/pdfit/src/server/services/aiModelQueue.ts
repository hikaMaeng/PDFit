import { aiModelTimeoutMs, DEFAULT_AI_MODEL_CONCURRENCY, isAiModelConcurrency, type AiModelProgress } from '../../common/protocol/ai-model/index.js';

export const AI_MODEL_PRIORITY = { background: 0, interactive: 1, foreground: 2 } as const;
type QueueStats = { active: number; pending: number; limit: number };
type QueueEntry = { priority: number; start(stats: QueueStats): Promise<void> };

export type AiModelQueueOptions = {
  signal?: AbortSignal;
  queueSignal?: AbortSignal;
  priority?: number;
  timeoutMs?: number | (() => number);
  onQueued?: (stats: QueueStats) => void;
  onStarted?: (stats: QueueStats) => void;
  onProgress?: (phase: AiModelProgress) => void;
};

export class AiModelQueue {
  private active = 0;
  private readonly pending: QueueEntry[] = [];

  constructor(private capacity = DEFAULT_AI_MODEL_CONCURRENCY, private readonly onIdle?: () => void) {}

  get limit() { return this.capacity; }
  get idle() { return this.active === 0 && this.pending.length === 0; }
  get waiting() { return this.pending.length; }

  setLimit(limit: number) {
    if (!isAiModelConcurrency(limit)) return;
    const grew = limit > this.capacity;
    this.capacity = limit;
    if (grew && this.pending.length) this.pump();
  }

  private pump() {
    while (this.active < this.capacity) {
      const entry = this.pending.shift();
      if (!entry) break;
      this.active += 1;
      void entry.start({ active: this.active, pending: this.pending.length, limit: this.capacity }).finally(() => {
        this.active -= 1;
        this.pump();
      });
    }
    if (this.idle) this.onIdle?.();
  }

  async run<T>(options: AiModelQueueOptions, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const { priority = AI_MODEL_PRIORITY.background, onQueued, onStarted, onProgress } = options;
    const waitingSignal = options.queueSignal ?? options.signal;
    waitingSignal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const remove = () => {
        const index = this.pending.indexOf(entry);
        if (index >= 0) this.pending.splice(index, 1);
      };
      const abort = () => { remove(); reject(waitingSignal?.reason); };
      const entry: QueueEntry = {
        priority,
        async start(stats) {
          waitingSignal?.removeEventListener('abort', abort);
          try {
            const timeoutMs = typeof options.timeoutMs === 'function' ? options.timeoutMs() : options.timeoutMs ?? aiModelTimeoutMs();
            const deadline = AbortSignal.timeout(timeoutMs);
            const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
            onStarted?.(stats);
            onProgress?.('running');
            signal.throwIfAborted();
            resolve(await work(signal));
          } catch (error) { reject(error); }
        },
      };
      const firstLower = this.pending.findIndex((pending) => pending.priority < priority);
      const position = firstLower < 0 ? this.pending.length : firstLower;
      this.pending.splice(position, 0, entry);
      waitingSignal?.addEventListener('abort', abort, { once: true });
      try {
        onQueued?.({ active: this.active, pending: this.pending.length, limit: this.capacity });
        if (this.active + position >= this.capacity) onProgress?.('queued');
      } catch (error) {
        waitingSignal?.removeEventListener('abort', abort);
        remove();
        reject(error);
      }
      this.pump();
    });
  }
}
