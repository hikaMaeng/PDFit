export type Position = { page: number };

export interface PositionStore<T extends Position> {
  read(): Promise<T | null>;
  save(state: T): Promise<void>;
}

/** One instance per open document. Only a change reported by the viewer can schedule a write. */
export class ReadingPosition<T extends Position> {
  private timer?: ReturnType<typeof setTimeout>;
  private current?: T;
  private savedPage: number;
  private saving?: T;
  private generation = 0;
  private target?: number;
  private refreshing = false;

  constructor(private readonly store: PositionStore<T>, initial: T | null) {
    // A missing or failed read opens at page 1. Never write that fallback back on first paint.
    this.savedPage = initial?.page ?? 1;
  }

  navigate = (page: number) => {
    this.generation++;
    this.target = this.current?.page === page ? undefined : page;
  };

  report = (state: T, immediate = false) => {
    const previous = this.current?.page;
    this.current = state;
    if (!immediate && previous === state.page) return;
    this.generation++;
    this.target = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    if (state.page === (this.saving?.page ?? this.savedPage)) return;
    if (immediate) return this.flush();
    this.timer = setTimeout(this.backgroundFlush, 1_000);
  };

  flush = async () => {
    clearTimeout(this.timer);
    this.timer = undefined;
    const state = this.current;
    if (!state || state.page === (this.saving?.page ?? this.savedPage)) return;
    // The store serializes writes per book. Include the last queued page when turning back.
    this.saving = state;
    try {
      await this.store.save(state);
      this.savedPage = state.page;
    } finally {
      if (this.saving === state) this.saving = undefined;
    }
  };

  backgroundFlush = () => { void this.flush().catch(() => {}); };

  async resume(move: (page: number) => void) {
    if (this.refreshing || !this.current || this.target !== undefined || this.timer || this.saving) return;
    this.refreshing = true;
    const generation = ++this.generation;
    try {
      if (this.current.page !== this.savedPage) await this.flush();
      const saved = await this.store.read();
      if (generation !== this.generation) return;
      if (!saved || saved.page === this.current.page) return;
      this.navigate(saved.page);
      this.current = undefined;
      this.savedPage = saved.page;
      move(saved.page);
    } catch { /* Keep the visible page until the next successful read. */ }
    finally { this.refreshing = false; }
  }

  cancelRead = () => { this.generation++; };
}
