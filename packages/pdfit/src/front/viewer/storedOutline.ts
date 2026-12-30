import type { BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import type { PdfOutlineResult } from '../../common/outlines/pdfOutline.js';
import type { OutlinePreview, OutlineReadObserver, OutlineStageUpdate } from '../../common/outlines/outlineProgress.js';
import type { OutlineTextRow } from '../../common/outlines/bookstoreOutline.js';

import type { AutoOutlineRequest } from '../../common/outlines/autoOutline.js';

export interface PdfOutlineStorage {
  cached?: AutoOutlineRequest['cached'];
  savePreview?(entries: BookOutlineEntry[], expected: BookOutlineEntry[] | null): Promise<'saved' | 'exists' | 'failed'>;
  /** Null means missing, an empty array means deleted, undefined means unsupported. */
  load(): Promise<BookOutlineEntry[] | null | undefined>;
  initialize(entries: BookOutlineEntry[]): Promise<'saved' | 'exists' | 'failed'>;
  save(entries: BookOutlineEntry[], generated?: boolean): Promise<boolean>;
  remove(): Promise<boolean>;
  subscribeChanges?(listener: () => void): () => void;
}

export type OutlineReader = (signal: AbortSignal, observer?: OutlineReadObserver, imported?: OutlineTextRow[] | AutoOutlineRequest, force?: boolean) => Promise<PdfOutlineResult>;
export type ViewerOutlineResult = PdfOutlineResult | { status: 'deleted' };

const OUTLINE_READ_TIMEOUT_MS = 30_000;

export function storedOutline(entries: BookOutlineEntry[]): ViewerOutlineResult {
  return entries.length ? { status: 'ok', entries, source: 'stored' } : { status: 'deleted' };
}

export async function tryReadPdfOutline(read: OutlineReader, observer?: OutlineReadObserver, stop?: AbortSignal): Promise<PdfOutlineResult> {
  const controller = new AbortController();
  const signal = stop ? AbortSignal.any([controller.signal, stop]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), OUTLINE_READ_TIMEOUT_MS);
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  let latest: OutlinePreview | undefined;
  let active: OutlineStageUpdate | undefined;
  const report: OutlineReadObserver = {
    stage(update) {
      if (signal.aborted) return;
      active = update.status === 'running' ? update : undefined;
      observer?.stage(update);
    },
    preview(result) {
      if (signal.aborted) return;
      latest = result;
      observer?.preview(result);
    },
  };
  const failed = (): PdfOutlineResult => {
    if (active) {
      const partial = latest && (stop?.aborted || active.stage === 'embedded'
        || (active.stage === 'match' && hasOutlineDestination(latest.entries)));
      observer?.stage({ ...active, status: partial ? 'partial' : 'failed' });
    }
    return latest ? { ...latest, interrupted: true } : { status: 'failed', reason: 'error' };
  };
  try {
    const result = await Promise.race([read(signal, report), aborted]);
    return result.status === 'failed' && result.reason === 'error' ? failed() : result;
  } catch {
    return failed();
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export function hasOutlineDestination(entries: BookOutlineEntry[]): boolean {
  return entries.some(({ page }) => page !== null);
}

export async function loadOutlineWithStorage(readFromPdf: OutlineReader, storage?: PdfOutlineStorage | null, observer?: OutlineReadObserver,
  prepared?: ReturnType<PdfOutlineStorage['load']>):
Promise<{ result: ViewerOutlineResult; canSave: boolean }> {
  if (storage) observer?.stage({ stage: 'storage', status: 'running' });
  const stored = await (prepared ?? storage?.load())?.catch(() => 'failed' as const);
  if (storage) observer?.stage({
    stage: 'storage', status: Array.isArray(stored) ? 'done' : stored === 'failed' ? 'failed' : 'empty',
  });
  if (Array.isArray(stored)) return { result: storedOutline(stored), canSave: true };

  const result = await tryReadPdfOutline(readFromPdf, observer);
  const canSave = stored === null;
  if (result.status !== 'ok') return { result: stored === 'failed' ? { status: 'failed', reason: 'error' } : result, canSave };
  const fresh = { ...result, source: result.source ?? 'pdf' } as const;
  observer?.preview(fresh);
  let initialized: 'saved' | 'exists' | 'failed' | undefined;
  if (storage && canSave && !result.interrupted && hasOutlineDestination(result.entries)) {
    observer?.stage({ stage: 'save', status: 'running' });
    initialized = await storage.initialize(result.entries).catch(() => 'failed' as const);
  }
  if (initialized === 'exists') {
    const current = await storage?.load().catch(() => undefined);
    if (Array.isArray(current)) {
      observer?.stage({ stage: 'save', status: 'empty' });
      observer?.stage({ stage: 'storage', status: 'done' });
      return { result: storedOutline(current), canSave };
    }
  }
  if (initialized) observer?.stage({ stage: 'save', status: initialized === 'saved' ? 'done' : 'failed' });
  return { result: { ...fresh, saved: initialized === 'saved' }, canSave };
}
