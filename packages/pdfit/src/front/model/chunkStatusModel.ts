import { PDF_CHUNK_STATUS_LIMIT, type PdfChunkState } from '../../common/protocol/pdfChunks.js';
import { chunkStatusApi, type ChunkBook } from '../api/chunkStatus.js';
import { Emitter } from './Emitter.js';

type DisplayState = PdfChunkState | 'checking' | 'unavailable';
const keyOf = (book: ChunkBook) => book.folder + '\0' + book.filename;

class Entry extends Emitter {
  state: DisplayState = 'checking';
  readers = 0;
  generation = 0;
  starting = false;
  constructor(readonly book: ChunkBook) { super(); }

  set(state: DisplayState) {
    if (this.state === state) return;
    this.state = state;
    this.emit();
  }
}

/** Only mounted books and outstanding commands are retained. Batch reads never enqueue jobs. */
export class ChunkStatusModel {
  private entries = new Map<string, Entry>();
  private dirty = new Set<Entry>();
  private reading = false;
  private scheduled = false;
  private poll?: ReturnType<typeof setTimeout>;

  constructor(private api = chunkStatusApi) {}

  version(book: ChunkBook) { return this.entries.get(keyOf(book))?.getVersion() ?? 0; }
  state(book: ChunkBook): DisplayState { return this.entries.get(keyOf(book))?.state ?? 'checking'; }

  subscribe(book: ChunkBook, listener: () => void) {
    const key = keyOf(book);
    const entry = this.entries.get(key) ?? new Entry(book);
    this.entries.set(key, entry);
    const unsubscribe = entry.subscribe(listener);
    if (++entry.readers === 1) this.request(entry);
    return () => {
      unsubscribe();
      if (--entry.readers === 0) {
        this.dirty.delete(entry);
        if (!entry.starting) this.entries.delete(key);
        if (!this.entries.size) { clearTimeout(this.poll); this.poll = undefined; }
      }
    };
  }

  refresh = () => {
    for (const entry of this.entries.values()) this.request(entry);
  };

  async activate(book: ChunkBook) {
    const key = keyOf(book);
    const entry = this.entries.get(key);
    if (!entry || entry.starting) return;
    if (entry.state === 'unavailable') {
      entry.set('checking');
      this.request(entry);
      return;
    }
    if (entry.state !== 'missing' && entry.state !== 'failed') return;
    // A read issued before this click must never restore the start button.
    ++entry.generation;
    entry.starting = true;
    this.dirty.delete(entry);
    entry.set('pending');
    try {
      entry.set(await this.api.start(book));
    } catch {
      entry.set('failed');
    } finally {
      entry.starting = false;
      if (!entry.readers) this.entries.delete(key);
      else if (this.state(book) === 'pending') this.request(entry);
    }
  }

  private request(entry: Entry) {
    if (!entry.readers || entry.starting) return;
    this.dirty.add(entry);
    if (this.scheduled || this.reading) return;
    this.scheduled = true;
    queueMicrotask(() => void this.flush());
  }

  private async flush() {
    this.scheduled = false;
    this.reading = true;
    while (this.dirty.size) {
      const batch: Entry[] = [];
      for (const entry of this.dirty) {
        this.dirty.delete(entry);
        batch.push(entry);
        if (batch.length === PDF_CHUNK_STATUS_LIMIT) break;
      }
      const tokens = batch.map(entry => entry.generation);
      const states = await this.api.read(batch.map(entry => entry.book)).catch(() => undefined);
      batch.forEach((entry, i) => {
        if (entry.readers && entry.generation === tokens[i]) entry.set(states?.[i] ?? 'unavailable');
      });
    }
    this.reading = false;
    // SSE normally delivers completion. Recheck only active work if a notification was lost.
    if (!this.poll && [...this.entries.values()].some(item => item.state === 'pending')) {
      this.poll = setTimeout(() => {
        this.poll = undefined;
        for (const entry of this.entries.values()) if (entry.state === 'pending') this.request(entry);
      }, 3000);
    }
  }
}

export const chunkStatusModel = new ChunkStatusModel();
