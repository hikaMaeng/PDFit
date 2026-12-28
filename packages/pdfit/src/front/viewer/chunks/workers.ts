import { createPdfDocumentEngine, type PdfDocumentEngine, type PdfRasterResult } from '@pdfgpu/core';
import type { PdfChunkManifest } from '../../../common/protocol/pdfChunks.js';
import { chunkError } from './http.js';

interface Slot {
  engine?: Promise<PdfDocumentEngine>;
  opened?: number;
  assigned?: number;
  pending: number;
  tail: Promise<void>;
}

const closed = () => new DOMException('Document closed', 'AbortError');

/** A slot owns one WASM instance. Its serial queue keeps a document alive
 * through the last render using it, including when a new chunk is assigned. */
export class ChunkWorkers {
  private readonly slots: Slot[] = [];
  private readonly warm = new Map<number, Blob>();
  private preparing = false;
  private disposed = false;

  constructor(private readonly manifest: PdfChunkManifest,
    private readonly center: () => number, private readonly visible: (id: number) => boolean,
    private readonly create = () => createPdfDocumentEngine({ poolSize: 1 }),
    private readonly limit = Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency || 4) - 1))) {}

  private slot(id: number) {
    const match = this.slots.find(slot => slot.assigned === id);
    if (match) return match;
    // On low-core devices allow one extra slot when every worker is displaying
    // a visible chunk. A speculative parse must never churn the current spread.
    if (this.slots.length < this.limit ||
        (this.slots.length < 4 && this.slots.every(s => this.visible(s.assigned!)))) {
      const slot: Slot = { pending: 0, tail: Promise.resolve() };
      this.slots.push(slot);
      return slot;
    }
    // Prefer an idle, distant document. Keep both sides of a spread open.
    const rank = (slot: Slot) => [
      slot.assigned === this.center() ? 2 : this.visible(slot.assigned!) ? 1 : 0,
      slot.pending,
      -Math.abs(this.center() - slot.assigned!),
    ];
    return this.slots.reduce((a, b) => {
      const first = rank(a), second = rank(b);
      for (let i = 0; i < first.length; i++) if (first[i] !== second[i]) return first[i] < second[i] ? a : b;
      return a;
    });
  }

  private run<T>(id: number, data: Blob, signal: AbortSignal | undefined,
    use: (engine: PdfDocumentEngine) => Promise<T>): Promise<T> {
    const slot = this.slot(id);
    slot.assigned = id;
    slot.pending++;
    const work = slot.tail.then(async () => {
      if (this.disposed) throw closed();
      signal?.throwIfAborted();
      const engine = await (slot.engine ??= this.create());
      if (this.disposed) throw closed();
      signal?.throwIfAborted();
      if (slot.opened !== id) {
        slot.opened = undefined;
        const actual = await engine.open(data);
        const range = this.manifest.chunks[id - 1];
        const first = range.start - 1;
        const expected = range.end - first;
        if (actual.pageCount !== expected || actual.pages.length !== expected ||
            actual.pages.some((page, i) => {
              const source = this.manifest.pages[first + i];
              return page.index !== i || page.rotation !== source.rotation ||
                Math.abs(page.widthPts - source.widthPts) > 0.5 || Math.abs(page.heightPts - source.heightPts) > 0.5;
            })) throw chunkError(422, 'geometry');
        slot.opened = id;
      }
      if (this.disposed) throw closed();
      signal?.throwIfAborted();
      return use(engine);
    }).catch(error => {
      if (!this.disposed && !signal?.aborted) this.release(slot);
      throw error;
    });
    // A cancelled render must not poison the next request on this slot.
    const finish = () => { slot.pending--; };
    slot.tail = work.then(finish, finish);
    return work;
  }

  prepare(id: number, blob: Blob) {
    if (this.disposed) return;
    this.warm.set(id, blob);
    this.prepareNext();
  }

  private prepareNext() {
    if (this.disposed || this.preparing || !this.warm.size) return;
    let nearest = this.warm.keys().next().value!;
    for (const id of this.warm.keys()) {
      if (Math.abs(id - this.center()) < Math.abs(nearest - this.center())) nearest = id;
    }
    const blob = this.warm.get(nearest)!;
    this.warm.delete(nearest);
    this.preparing = true;
    // Only one speculative parse at a time. A failed warm-up is retried on demand.
    void this.run(nearest, blob, undefined, async () => {}).catch(() => {}).finally(() => {
      this.preparing = false;
      this.prepareNext();
    });
  }

  async draw(id: number, blob: Blob, signal: AbortSignal | undefined,
    render: (engine: PdfDocumentEngine) => Promise<PdfRasterResult>) {
    this.warm.delete(id);
    const result = await this.run(id, blob, signal, render);
    if (this.disposed || signal?.aborted) {
      if ('close' in result.source) result.source.close();
      throw signal?.reason ?? closed();
    }
    return result;
  }

  private release(slot: Slot) {
    void slot.engine?.then(engine => engine.dispose()).catch(() => {});
    slot.engine = undefined;
    slot.opened = undefined;
  }

  dispose() {
    this.disposed = true;
    this.warm.clear();
    this.slots.forEach(slot => this.release(slot));
  }
}
