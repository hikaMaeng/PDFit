import { createPdfDocumentEngine, type PdfDocumentEngine, type PdfRasterResult } from '@pdfgpu/core';
import type { PdfChunkManifest } from '../../../common/protocol/pdfChunks.js';
import { chunkError } from './http.js';

interface Slot {
  engine?: Promise<PdfDocumentEngine>;
  opened?: number;
  assigned?: number;
  pending: number;
  renders: number;
  tail: Promise<void>;
}

const MAX_DUPLICATE_BYTES = 16 * 1024 * 1024;
export const chunkWorkerLimit = () => Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency || 4) - 1));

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
    private readonly limit = chunkWorkerLimit()) {}

  private allocate() {
    const slot: Slot = { pending: 0, renders: 0, tail: Promise.resolve() };
    this.slots.push(slot);
    return slot;
  }

  private slot(id: number, data: Blob, speculative: boolean) {
    const matches = this.slots.filter(slot => slot.assigned === id).sort((a, b) => a.pending - b.pending);
    const match = matches[0];
    if (match) {
      // A second PDFium instance costs another copy of the source bytes.
      // Never evict an active spread, or grow the pool just for speculation.
      if (speculative || !match.renders || matches.length >= 2 || data.size > MAX_DUPLICATE_BYTES ||
          this.limit < 2 || !this.visible(id)) return match;
      if (this.slots.length < this.limit) return this.allocate();
      const spare = this.slots.find(s => !s.pending && !this.visible(s.assigned!));
      return spare ?? match;
    }
    // A low-core device can still display a spread across two chunks.
    if (this.slots.length < this.limit || (!speculative && this.visible(id) &&
        this.slots.length < 4 && this.slots.every(s => this.visible(s.assigned!)))) return this.allocate();
    // Prefer an idle, distant document. Keep both sides of a spread open.
    const rank = (slot: Slot) => [
      speculative && (slot.pending || this.visible(slot.assigned!)) ? 1 : 0,
      this.slots.some(other => other !== slot && other.assigned === slot.assigned) ? 0 :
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
    use: (engine: PdfDocumentEngine) => Promise<T>, speculative = false): Promise<T> {
    if (this.disposed) return Promise.reject(closed());
    if (signal?.aborted) return Promise.reject(signal.reason);
    const slot = this.slot(id, data, speculative);
    slot.assigned = id;
    slot.pending++;
    if (!speculative) slot.renders++;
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
    const finish = () => {
      slot.pending--;
      if (!speculative) slot.renders--;
    };
    slot.tail = work.then(finish, finish);
    return work;
  }

  canPrefetch(id: number) {
    return this.slots.length < this.limit || this.slots.some(slot =>
      slot.assigned === id || (!slot.pending && !this.visible(slot.assigned!)));
  }

  prepare(id: number, blob: Blob) {
    if (this.disposed || !this.near(id) || this.slots.some(slot => slot.assigned === id)) return;
    this.warm.set(id, blob);
    this.prepareNext();
  }

  private near(id: number) {
    return this.visible(id) || Math.abs(id - this.center()) <= 1;
  }

  private prepareNext() {
    if (this.disposed || this.preparing || !this.warm.size) return;
    for (const id of this.warm.keys()) {
      if (!this.near(id) || this.slots.some(slot => slot.assigned === id)) this.warm.delete(id);
    }
    if (!this.warm.size) return;
    let nearest = this.warm.keys().next().value!;
    for (const id of this.warm.keys()) {
      if (Math.abs(id - this.center()) < Math.abs(nearest - this.center())) nearest = id;
    }
    const blob = this.warm.get(nearest)!;
    this.warm.delete(nearest);
    // Warm-up must not occupy a busy or visible slot. A later draw can always open the Blob.
    if (!this.canPrefetch(nearest)) {
      this.warm.clear();
      return;
    }
    this.preparing = true;
    // Only one speculative parse at a time. A failed warm-up is retried on demand.
    void this.run(nearest, blob, undefined, async () => {}, true).catch(() => {}).finally(() => {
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
