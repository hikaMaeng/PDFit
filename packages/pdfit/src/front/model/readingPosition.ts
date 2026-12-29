export type Position = { page: number };

export interface PositionStore<T extends Position> {
  read(): Promise<T | null>;
  save(state: T): Promise<void>;
}

/** One instance per open document. Only a change reported by the viewer can schedule a write. */
export class ReadingPosition<T extends Position> {
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: T;
  private current?: T;
  private generation = 0;
  private target?: number;
  private refreshing = false;

  constructor(private readonly store: PositionStore<T>, private initial: T | null,
    private failed: boolean) {}

  navigate = (page: number) => {
    this.generation++;
    this.target = this.current?.page === page ? undefined : page;
  };

  report = (state: T, immediate = false) => {
    const previous = this.current;
    if (!immediate && previous && JSON.stringify(previous) === JSON.stringify(state)) return;
    this.current = state;
    this.generation++;
    this.target = undefined;
    // The first paint reflects this device's layout. A failed read must not reset the DB to page 1.
    if (!immediate && this.failed && state.page === 1) return;
    this.failed = false;
    if (!immediate && !previous && this.initial?.page === state.page) return;
    this.pending = state;
    if (immediate) return this.flush();
    // A tab may be discarded without pagehide. Send a keepalive write on the page change.
    if (previous?.page !== state.page) return this.backgroundFlush();
    // Coalesce layout changes on the same page.
    this.timer ??= setTimeout(this.backgroundFlush, 350);
  };

  flush = async () => {
    clearTimeout(this.timer);
    this.timer = undefined;
    const state = this.pending;
    if (!state) return;
    this.pending = undefined;
    try {
      await this.store.save(state);
    } catch (error) {
      if (this.current === state) this.pending = state;
      throw error;
    }
  };

  backgroundFlush = () => { void this.flush().catch(() => {}); };

  async resume(move: (page: number) => void) {
    if (this.refreshing || !this.current || this.target !== undefined) return;
    this.refreshing = true;
    const generation = ++this.generation;
    try {
      if (this.pending) await this.flush();
      const saved = await this.store.read();
      if (generation !== this.generation) return;
      this.failed = false;
      if (!saved || saved.page === this.current.page) return;
      this.navigate(saved.page);
      this.current = undefined;
      this.initial = saved;
      move(saved.page);
    } catch { /* Keep the visible page until the next successful read. */ }
    finally { this.refreshing = false; }
  }

  cancelRead = () => { this.generation++; };
}
