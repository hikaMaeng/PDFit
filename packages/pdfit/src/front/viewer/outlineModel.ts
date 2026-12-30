import { Emitter } from '../model/page-translation/Emitter.js';
import { BOOK_OUTLINE_MAX_DEPTH, BOOK_OUTLINE_MAX_ENTRIES, parseBookOutlineEntries, type BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import { hasOutlineDestination, loadOutlineWithStorage, storedOutline, tryReadPdfOutline, type OutlineReader, type PdfOutlineStorage, type ViewerOutlineResult } from './storedOutline.js';
import type { OutlinePreview, OutlineReadObserver, OutlineStage, OutlineStageUpdate } from '../../common/outlines/outlineProgress.js';
import { MAX_OUTLINE_TEXT_LENGTH, outlineTextEntries, parseOutlineText, type OutlineTextRow } from '../../common/outlines/bookstoreOutline.js';

export class OutlineProgress extends Emitter {
  readonly steps = new Map<OutlineStage, OutlineStageUpdate>();

  update(step: OutlineStageUpdate) {
    this.steps.set(step.stage, step);
    this.emit();
  }

  clear() {
    this.steps.clear();
    this.emit();
  }
}

type DraftRow = { id: number; depth: number; entry?: BookOutlineEntry };

// See docs/api.md#table-of-contents-endpoints for storage and initialization semantics.
export class OutlineModel {
  private readonly listeners = new Set<() => void>();
  private version = 0;
  needsLoad = true;
  private nextRow = 0;
  private preview: OutlinePreview | null = null;
  private imported: OutlinePreview | null = null;
  private importedRows: OutlineTextRow[] = [];
  private importController: AbortController | null = null;
  readonly progress = new OutlineProgress();
  get hasProgress() { return this.progress.steps.size > 0; }
  result: ViewerOutlineResult | null = null;
  canSave = false;
  pending: 'load' | 'generate' | 'change' | null = null;
  retained = false;
  error: 'empty' | 'read' | 'write' | 'conflict' | 'invalid' | 'invalidRaw' | 'invalidOffset' | null = null;
  mode: 'view' | 'edit' | 'delete' | 'import' | 'review' | 'auto' = 'view';
  autoRange?: { start: number; end: number };
  private autoController?: AbortController;
  autoError?: 'range' | 'missing' | 'read';
  rawText = '';
  readonly draft: DraftRow[] = [];

  constructor(private readonly readPdf: OutlineReader, private readonly storage?: PdfOutlineStorage | null) {}

  getVersion = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private emit() {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  get visibleOutline(): ViewerOutlineResult | null {
    if (this.mode === 'review') return this.preview ?? this.imported;
    if (this.pending === 'load') return this.preview ?? this.result;
    if (this.pending === 'generate' && this.result?.status !== 'ok') return this.preview ?? this.result;
    return this.result;
  }

  private readonly observer: OutlineReadObserver = {
    stage: (update) => {
      const first = !this.hasProgress;
      this.progress.update(update);
      if (first) this.emit(); // The dialog only needs to enable the log button once.
    },
    preview: (result) => {
      this.preview = result;
      this.emit();
    },
  };

  private async generate(kind: 'load' | 'generate', action: () => Promise<void>) {
    if (this.pending) return;
    this.pending = kind;
    this.resetView();
    this.progress.clear();
    this.retained = false;
    this.preview = null;
    this.emit();
    try {
      await action();
    } finally {
      this.preview = null;
      this.finishPending();
    }
  }

  private preparing?: ReturnType<PdfOutlineStorage['load']>;

  // A speculative miss must not start PDF extraction, a bookstore lookup or a write.
  async prepareStored() {
    if (!this.storage || this.preparing || !this.needsLoad || this.pending || this.mode !== 'view') return;
    const request = this.preparing = this.storage.load();
    try {
      const entries = await request;
      if (this.preparing !== request || !Array.isArray(entries)) return;
      this.needsLoad = false;
      this.result = storedOutline(entries);
      this.canSave = true;
      this.progress.update({ stage: 'storage', status: 'done' });
      this.emit();
    } catch { /* A real open retries the storage read. */ }
    finally { if (this.preparing === request) this.preparing = undefined; }
  }

  load = () => this.generate('load', async () => {
    this.needsLoad = false;
    const request = this.preparing;
    this.preparing = undefined;
    const { result, canSave } = await loadOutlineWithStorage(this.readPdf, this.storage, this.observer, request);
    if (!this.needsLoad) {
      this.result = result;
      this.canSave = canSave;
    }
  });

  invalidate = () => {
    this.preparing = undefined;
    if (this.needsLoad) return;
    this.needsLoad = true;
    if (this.mode !== 'view' && !this.pending) this.error = 'conflict';
    this.emit();
  };

  private finishPending() {
    if (this.needsLoad && this.mode !== 'view') this.error = 'conflict';
    this.pending = null;
    this.emit();
  }

  private resetView() {
    this.mode = 'view';
    this.autoRange = undefined;
    this.autoError = undefined;
    this.importedRows = [];
    this.draft.length = 0;
    this.error = null;
    if (this.imported) {
      this.imported = null;
      this.progress.clear();
    }
  }

  cancel = () => {
    if (this.autoController) {
      this.autoController.abort();
      return;
    }
    if (this.pending) return;
    if (this.mode === 'edit' && this.imported) {
      this.mode = 'review';
      this.error = null;
      this.draft.length = 0;
      this.emit();
      return;
    }
    this.resetView();
    this.emit();
  };

  buildFromPages = async (pageCount: number, start?: number, end?: number) => {
    if (this.pending || !this.canSave || this.needsLoad) return;
    if (start !== undefined || end !== undefined) {
      if (!Number.isInteger(start) || !Number.isInteger(end) || start! < 1 || end! < start! || end! > pageCount) {
        this.autoError = 'range';
        this.emit();
        return;
      }
    }
    const range = start !== undefined && end !== undefined ? { start, end } : undefined;
    const controller = this.autoController = new AbortController();
    const { signal } = controller;
    this.resetView();
    this.progress.clear();
    this.retained = false;
    this.mode = 'auto';
    this.pending = 'generate';
    this.autoRange = range;
    this.emit();
    try {
      const result = await this.readPdf(signal, this.observer, {
        range, cached: this.storage?.cached,
        extracted: (found, rows) => {
          if (signal.aborted) return;
          this.autoRange = found;
          this.importedRows = rows;
          this.emit();
        },
      });
      if (signal.aborted) return;
      if (result.status === 'failed') {
        this.autoError = result.reason === 'empty' ? 'missing' : 'read';
        return;
      }
      this.imported = result;
      this.mode = 'review';
    } catch {
      if (!signal.aborted) this.autoError = 'read';
    } finally {
      this.autoController = undefined;
      this.preview = null;
      if (signal.aborted) {
        this.progress.clear();
        this.resetView();
      }
      this.finishPending();
    }
  };

  openImport = () => {
    if (this.pending || !this.canSave) return;
    this.resetView();
    this.mode = 'import';
    this.emit();
  };

  setRawText(text: string) {
    this.rawText = text;
    if (this.error === 'invalidRaw') this.error = null;
    this.emit();
  }

  extract = () => this.generate('generate', async () => {
    this.observer.stage({ stage: 'parse', status: 'running' });
    const rows = this.rawText.length <= MAX_OUTLINE_TEXT_LENGTH ? parseOutlineText(this.rawText) : [];
    this.observer.stage({ stage: 'parse', status: rows.length ? 'done' : 'empty' });
    if (!rows.length) {
      this.mode = 'import';
      this.error = 'invalidRaw';
      return;
    }
    const initial: OutlinePreview = { status: 'ok', entries: outlineTextEntries(rows), source: 'text' };
    this.mode = 'review';
    this.imported = initial;
    this.importedRows = rows;
    const controller = new AbortController();
    this.importController = controller;
    const result = await tryReadPdfOutline((signal, observer) => {
      observer?.preview(initial);
      return this.readPdf(signal, observer, rows);
    }, this.observer, controller.signal);
    this.importController = null;
    if (result.status === 'ok') this.imported = result;
  });

  finishImportMatching = () => this.importController?.abort();

  get hasUnlinkedPrintedPages() {
    return this.imported?.entries.some(({ key, page }) => page === null && /^\d+$/.test(this.importedRows[Number(key)]?.printed ?? ''));
  }

  applyImportOffset(values: FormData, pageCount: number) {
    if (this.pending || this.mode !== 'review' || !this.imported) return;
    const printed = Number(values.get('printed'));
    const physical = Number(values.get('physical'));
    const entries = this.imported.entries.map((entry) => {
      const label = Number(this.importedRows[Number(entry.key)]?.printed);
      const page = label + physical - printed;
      const inContents = this.autoRange && page >= this.autoRange.start && page <= this.autoRange.end;
      return !inContents && entry.page === null && Number.isInteger(label) && label > 0 && page >= 1 && page <= pageCount
        ? { ...entry, page } : entry;
    });
    if (!Number.isInteger(printed) || printed < 1 || !Number.isInteger(physical)
      || physical < 1 || physical > pageCount || !entries.some((entry, index) => entry !== this.imported?.entries[index])) {
      this.error = 'invalidOffset';
    } else {
      this.error = null;
      this.imported = { ...this.imported, entries };
    }
    this.emit();
  }

  edit = () => {
    if (this.pending || !this.canSave) return;
    const source = this.mode === 'review' ? this.imported : this.result;
    this.error = null;
    this.draft.length = 0;
    this.mode = 'edit';
    const entries = source?.status === 'ok' ? source.entries : [];
    this.draft.push(...entries.map((entry) => ({ id: this.nextRow++, depth: entry.depth, entry })));
    if (!this.draft.length) this.draft.push({ id: this.nextRow++, depth: 0 });
    this.emit();
  };

  insertBelow(index: number) {
    const row = this.draft[index];
    if (this.pending || this.mode !== 'edit' || this.draft.length >= BOOK_OUTLINE_MAX_ENTRIES || !row) return;
    this.draft.splice(index + 1, 0, { id: this.nextRow++, depth: row.depth });
    this.emit();
  }

  shiftDepth(index: number, step: -1 | 1) {
    const row = this.draft[index];
    if (this.pending || this.mode !== 'edit' || !row) return;
    const depth = row.depth + step;
    if (depth < 0 || depth >= BOOK_OUTLINE_MAX_DEPTH) return;
    row.depth = depth;
    this.emit();
  }

  removeRow(index: number) {
    if (this.pending || this.mode !== 'edit' || !this.draft[index]) return;
    this.draft.splice(index, 1);
    if (!this.draft.length) this.draft.push({ id: this.nextRow++, depth: 0 });
    this.emit();
  }

  confirmDelete = () => {
    if (this.pending || !this.canSave) return;
    this.resetView();
    this.mode = 'delete';
    this.emit();
  };

  private async change(action: () => Promise<void>) {
    if (this.pending) return;
    if (this.needsLoad) {
      this.error = 'conflict';
      this.emit();
      return;
    }
    this.error = null;
    this.pending = 'change';
    this.emit();
    try {
      await action();
    } catch {
      this.error = 'write';
    } finally {
      this.finishPending();
    }
  }

  regenerate = () => this.generate('generate', async () => {
    const result = await tryReadPdfOutline((signal, observer) => this.readPdf(signal, observer, undefined, true), this.observer);
    if (result.status === 'failed') {
      this.error = result.reason === 'empty' ? 'empty' : 'read';
      return;
    }
    const hasDestination = hasOutlineDestination(result.entries);
    const previous = this.result;
    if ((!hasDestination || result.interrupted) && previous?.status === 'ok'
      && (previous.source === 'stored' || hasOutlineDestination(previous.entries))) {
      this.retained = true;
      return;
    }
    const fresh = { ...result, source: result.source ?? 'pdf' } as const;
    this.result = fresh;
    let saved = false;
    if (this.storage && this.canSave && hasDestination && !result.interrupted) {
      this.observer.stage({ stage: 'save', status: 'running' });
      saved = await this.storage.save(result.entries, true).catch(() => false);
      this.observer.stage({ stage: 'save', status: saved ? 'done' : 'failed' });
    }
    this.result = { ...fresh, saved };
  });

  remove = () => this.change(async () => {
    if (!await this.storage?.remove()) throw new Error('Outline deletion failed');
    this.result = { status: 'deleted' };
    this.progress.clear();
    this.retained = false;
    this.resetView();
  });

  private async saveEntries(entries: BookOutlineEntry[]) {
    if (this.autoRange && this.storage?.savePreview) {
      const expected = this.result?.status === 'deleted' ? [] :
        this.result?.status === 'ok' && (this.result.source === 'stored' || this.result.saved) ? this.result.entries : null;
      const status = await this.storage.savePreview(entries, expected);
      if (status === 'exists') {
        this.needsLoad = true;
        return;
      }
      if (status !== 'saved') throw new Error('Outline write failed');
    } else if (!await this.storage?.save(entries)) throw new Error('Outline write failed');
    this.result = { status: 'ok', entries, source: 'stored' };
    if (this.imported && !this.autoRange) this.rawText = '';
    this.progress.clear();
    this.retained = false;
    this.resetView();
  }

  setEntryPage(key: string, page: number | null, pageCount: number) {
    if (this.pending || !this.canSave || this.mode !== 'view' || this.result?.status !== 'ok') return;
    if (page !== null && (!Number.isInteger(page) || page < 1 || page > pageCount)) return;

    const entry = this.result.entries.find((item) => item.key === key);
    if (!entry || entry.page === page) return;
    const entries = this.result.entries.map((item) => item === entry ? { ...item, page } : item);
    return this.change(() => this.saveEntries(entries));
  }

  save(values: FormData, pageCount: number) {
    return this.change(async () => {
      const rows = this.draft.map(({ id, depth }, index) => {
        const page = String(values.get(`page-${id}`) ?? '').trim();
        return {
          key: String(index),
          title: String(values.get(`title-${id}`) ?? '').trim(),
          page: page === '' ? null : Number(page),
          depth,
        };
      });
      const entries = parseBookOutlineEntries(rows);
      if (!entries || entries.some(({ title, page }) => !title || (page !== null && page > pageCount))) {
        this.error = 'invalid';
        return;
      }
      await this.saveEntries(entries);
    });
  }
}

// Readers are bound to a viewer document. Weak keys let closed viewers be collected.
const models = new WeakMap<OutlineReader, { storage?: PdfOutlineStorage | null; model: OutlineModel }>();

export function getOutlineModel(readPdf: OutlineReader, storage?: PdfOutlineStorage | null): OutlineModel {
  const existing = models.get(readPdf);
  if (existing && existing.storage === storage) return existing.model;
  const model = new OutlineModel(readPdf, storage);
  models.set(readPdf, { storage, model });
  return model;
}
