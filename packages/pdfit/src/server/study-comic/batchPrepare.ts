import { isOcrScanActive, type OcrScanJob } from '../../common/protocol/ocr/scan.js';
import { parseBookOutlineEntries, type BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import type { MetadataStore } from '../../shared/index.js';
import { buildOutlineFromSavedOcr } from '../book-bot/outlineOcr.js';
import type { BookBotPage, BookBotStore } from '../book-bot/types.js';
import type { OcrService, PageOcrResult } from '../ocr/ocrService.js';
import { OcrScanError } from '../ocr/ocrScan.js';
import { linkBatchOutline } from './outlineLinks.js';

type Book = { folder: string; filename: string };
type Preparation = { state: 'waiting' | 'done' | 'failed'; done?: number; total?: number; detail?: string };
type ReadCachedPages = (pageIndices: number[]) => Promise<Array<PageOcrResult | null>>;
type ScanProgress = { key: string; id: string; total: number; startPage: number; endPage: number;
  processed: number; confirmedDone: number; earlierSavedInRange: number; covered: Set<number>; sortedCovered: number[] };

const TEXT_LAYER_LOOKAHEAD = 7;
const TEXT_LAYER_ATTEMPT_LIMIT = 32;
const TEXT_LAYER_MISS_LIMIT = 3;

function countPagesBefore(sorted: number[], index: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (sorted[mid] < index) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function trackedScanDone(job: OcrScanJob, progress: ScanProgress): number | undefined {
  const { scanQueue, activePages, startPage, processedPages } = job;
  const endPage = job.endPage ?? progress.total;
  if (job.status !== 'running' || job.pageCount !== progress.total || !scanQueue ||
      !Array.isArray(activePages) || !Array.isArray(scanQueue.retryPages) ||
      !Number.isSafeInteger(startPage) || !Number.isSafeInteger(endPage) ||
      startPage < 1 || endPage < startPage || endPage > progress.total ||
      !Number.isSafeInteger(processedPages) || processedPages < 0) return;

  const { nextPage, retryPages } = scanQueue;
  if (nextPage !== null && (!Number.isSafeInteger(nextPage) || nextPage < startPage || nextPage > endPage)) return;
  const dispatchedThrough = nextPage === null ? endPage : nextPage - 1;
  const pending = new Set<number>();
  let savedPending = 0;
  for (const pages of [activePages, retryPages]) {
    for (const page of pages) {
      if (!Number.isSafeInteger(page) || page < startPage || page > dispatchedThrough) return;
      if (pending.has(page)) continue;
      pending.add(page);
      if (progress.covered.has(page - 1)) savedPending++;
    }
  }

  // Exhausted attempts can leave the queue without contributing to the processed count.
  if (dispatchedThrough - startPage + 1 - pending.size !== processedPages) return;
  const savedDispatched = countPagesBefore(progress.sortedCovered, dispatchedThrough) -
    countPagesBefore(progress.sortedCovered, startPage - 1);
  return progress.covered.size + (processedPages - savedDispatched + savedPending);
}

function scanDone(job: OcrScanJob, progress: ScanProgress): number {
  if (job.startPage !== progress.startPage || (job.endPage ?? progress.total) !== progress.endPage) return progress.covered.size;
  const done = trackedScanDone(job, progress);
  if (done !== undefined) {
    progress.confirmedDone = Math.max(progress.confirmedDone, done);
    return progress.confirmedDone;
  }
  // Without an exact snapshot, subtract every previously saved page in the scan range.
  const added = Number.isSafeInteger(job.processedPages) && Number.isSafeInteger(progress.processed)
    ? Math.max(0, job.processedPages - progress.processed - progress.earlierSavedInRange) : 0;
  return Math.min(progress.total, Math.max(progress.confirmedDone, progress.covered.size + added));
}

function validOutline(value: unknown, pageCount: number): BookOutlineEntry[] | null {
  const entries = parseBookOutlineEntries(value);
  return entries?.some(({ page }) => page !== null) && entries.every(({ title, page }) =>
    title.trim() && !title.includes('\0') && (page === null || page <= pageCount)) ? entries : null;
}

async function outlineFromOcr(ocr: OcrService, book: Book, total: number, readCachedPages: ReadCachedPages,
  base: BookOutlineEntry[] | null): Promise<BookOutlineEntry[]> {
  const { folder, filename } = book;
  const { pages } = await ocr.listScanPages(folder, filename);
  if (!pages.length) return [];
  const saved = new Set(pages);
  const cache = new Map<number, BookBotPage | null>();
  const reader: Pick<BookBotStore, 'pages'> = {
    async pages(_book, ranges) {
      const results: BookBotPage[] = [];
      for (const { first, last } of ranges) {
        const pending: number[] = [];
        for (let page = first; page <= (last ?? total); page++) {
          if (saved.has(page - 1) && !cache.has(page)) pending.push(page);
        }
        for (let offset = 0; offset < pending.length; offset += 32) {
          const chunk = pending.slice(offset, offset + 32);
          const savedPages = await readCachedPages(chunk.map(page => page - 1));
          for (const [index, page] of chunk.entries()) {
            const text = savedPages[index]?.text.trim();
            cache.set(page, text ? { page, text } : null);
          }
        }
        for (let page = first; page <= (last ?? total); page++) {
          const result = cache.get(page);
          if (result) results.push(result);
        }
      }
      return results;
    },
  };
  if (base) {
    const linked = linkBatchOutline(base, await reader.pages(book, [{ first: 1, last: total }]), total);
    if (validOutline(linked, total)) return linked;
  }
  // The shared outline builder and its matcher only use the store's page reader.
  const { entries } = await buildOutlineFromSavedOcr(book, filename.replace(/\.pdf$/i, ''), total, reader as BookBotStore);
  return entries.some(entry => entry.page === null)
    ? linkBatchOutline(entries, await reader.pages(book, [{ first: 1, last: total }]), total) : entries;
}

export function createBatchPrepare(ocr: OcrService, metadata: MetadataStore) {
  const reportedOcrFailures = new Map<string, string>();
  let activeProgress: ScanProgress | null = null;
  const lookahead = new Map<string, { attempted: Set<number>; misses: number }>();
  let lookaheadRunning = false;

  function trackScan(key: string, job: OcrScanJob, total: number, covered: Set<number>) {
    const { startPage } = job;
    const endPage = job.endPage ?? total;
    const sortedCovered = [...covered].sort((a, b) => a - b);
    const earlierSavedInRange = sortedCovered.filter(page => page + 1 >= startPage && page + 1 <= endPage).length;
    return activeProgress = { key, id: job.id, total, startPage, endPage, processed: job.processedPages,
      confirmedDone: covered.size, earlierSavedInRange, covered, sortedCovered };
  }

  function precheckTextLayer({ folder, filename }: Book, key: string, scanId: string, total: number, covered: Set<number>) {
    if (lookaheadRunning || !ocr.loadPageTextLayer) return;
    const job = ocr.scan?.get(folder, filename);
    const queue = job?.scanQueue;
    if (job?.id !== scanId || job.status !== 'running' || queue?.nextPage == null ||
        !Number.isSafeInteger(queue.nextPage) || !Array.isArray(job.activePages) || !Array.isArray(queue.retryPages)) return;
    const vision = job.activePages.filter(page => job.modelPages?.[page] === 'running').length;
    if (vision < 2 || vision * 2 < job.activePages.length) return;

    const state = lookahead.get(key) ?? { attempted: new Set<number>(), misses: 0 };
    lookahead.set(key, state);
    if (state.attempted.size >= TEXT_LAYER_ATTEMPT_LIMIT || state.misses >= TEXT_LAYER_MISS_LIMIT) return;
    const last = Math.min(total, job.endPage ?? total, queue.nextPage + TEXT_LAYER_LOOKAHEAD);
    for (let page = queue.nextPage + 2; page <= last; page++) {
      if (state.attempted.has(page) || covered.has(page - 1) || job.activePages.includes(page) || queue.retryPages.includes(page)) continue;
      state.attempted.add(page);
      lookaheadRunning = true;
      const started = performance.now();
      void (async () => {
        let outcome = 'failed';
        try {
          const result = await ocr.loadPageTextLayer(folder, filename, page - 1);
          if (result?.cached) {
            if (result.source === 'text-layer') state.misses = 0;
            outcome = 'cached';
          } else if (result?.source === 'text-layer') {
            state.misses = 0;
            outcome = 'saved';
          } else {
            state.misses++;
            outcome = 'no-trusted-text';
          }
        } catch {
          // The normal scanner owns retries and the final coverage check.
        } finally {
          lookaheadRunning = false;
          console.log('[study-batch] text-layer precheck', JSON.stringify({ jobId: scanId, page, outcome, elapsedMs: Math.round(performance.now() - started) }));
        }
      })();
      break;
    }
  }

  async function prepareOcr({ folder, filename }: Book): Promise<Preparation> {
    const scan = ocr.scan;
    const job = scan?.get(folder, filename) ?? null;
    const key = JSON.stringify([folder, filename]);
    const active = job && isOcrScanActive(job);
    if (active && activeProgress?.key === key && activeProgress.id === job.id &&
        (job.pageCount === null || activeProgress.total === job.pageCount)) {
      precheckTextLayer({ folder, filename }, key, job.id, activeProgress.total, activeProgress.covered);
      return { state: 'waiting', done: scanDone(job, activeProgress), total: activeProgress.total };
    }
    if (active && job.pageCount === null) return { state: 'waiting' };

    const total = active ? job.pageCount! : await ocr.pdfPageCount(folder, filename);
    if (!Number.isSafeInteger(total) || total < 1) return { state: 'failed', detail: 'ocr-invalid-page-count' };
    const { pages, blankPages } = await ocr.listScanPages(folder, filename);
    const covered = new Set([...pages, ...blankPages].filter(page => Number.isSafeInteger(page) && page >= 0 && page < total));
    const progress = { done: covered.size, total };
    if (active) {
      const scanProgress = trackScan(key, job, total, covered);
      precheckTextLayer({ folder, filename }, key, job.id, total, covered);
      return { state: 'waiting', done: scanDone(job, scanProgress), total };
    }
    if (activeProgress?.key === key) activeProgress = null;
    if (covered.size === total) {
      reportedOcrFailures.delete(key);
      lookahead.delete(key);
      return { state: 'done', ...progress };
    }
    if (!scan) return { state: 'failed', ...progress, detail: 'ocr-scan-unavailable' };

    let firstMissing = 1;
    while (covered.has(firstMissing - 1)) firstMissing++;
    if (job && reportedOcrFailures.get(key) !== job.id) {
      const last = Math.min(total, job.endPage ?? total);
      let failedPage = Math.max(1, job.startPage);
      while (failedPage <= last && covered.has(failedPage - 1)) failedPage++;
      if (job.status !== 'completed' || failedPage <= last) {
        reportedOcrFailures.set(key, job.id);
        const reason = job.failure ?? (job.status === 'completed' ? 'missing-pages' : job.status);
        return { state: 'failed', ...progress, detail: `ocr-${reason}:page=${job.failedPage ?? (failedPage <= last ? failedPage : firstMissing)}` };
      }
    }
    trackScan(key, scan.start(folder, filename, firstMissing), total, covered);
    reportedOcrFailures.delete(key);
    return { state: 'waiting', ...progress };
  }

  async function prepareOutline(book: Book): Promise<Preparation> {
    const { folder, filename } = book;
    if (!metadata.getBookOutline) return { state: 'failed', detail: 'outline-storage-unavailable' };
    const existing = await metadata.getBookOutline(folder, filename);
    if (existing?.length === 0) return { state: 'failed', detail: 'outline-deleted' };
    const readMany = ocr.getCachedPages?.bind(ocr, folder, filename);
    const sourceRevision = existing === null && readMany ? (await readMany([])).sourceRevision : undefined;
    const total = await ocr.pdfPageCount(folder, filename);
    if (!Number.isSafeInteger(total) || total < 1) return { state: 'failed', detail: 'outline-invalid-page-count' };
    const stored = (value: BookOutlineEntry[] | null): Preparation => {
      const entries = validOutline(value, total);
      if (!entries) return { state: 'failed', detail: value?.length === 0 ? 'outline-deleted' : 'outline-unusable' };
      return { state: 'done', done: entries.filter(({ page }) => page !== null).length, total: entries.length };
    };
    if (existing !== null) return stored(existing);
    if (!metadata.initializeBookOutline) return { state: 'failed', detail: 'outline-initialization-unavailable' };

    const result = await ocr.readPdfOutline?.(folder, filename).catch((error: unknown) => {
      if (error instanceof OcrScanError && error.reason === 'source-changed') throw error;
      return { status: 'failed', reason: 'error' } as const;
    });
    const pdfEntries = result?.status === 'ok' && !result.interrupted ? parseBookOutlineEntries(result.entries) : null;
    const fromPdf = validOutline(pdfEntries, total);
    const readCachedPages: ReadCachedPages = async indices => {
      if (readMany) return (await readMany(indices, sourceRevision)).pages;
      const pages = [];
      for (const index of indices) pages.push(await ocr.getCachedPage(folder, filename, index));
      return pages;
    };
    let candidate = fromPdf;
    if (!fromPdf || fromPdf.some(entry => entry.page === null)) {
      try {
        candidate = validOutline(await outlineFromOcr(ocr, book, total, readCachedPages, pdfEntries), total) ?? fromPdf;
      } catch (error) {
        if (!fromPdf || (error instanceof OcrScanError && error.reason === 'source-changed')) throw error;
      }
    }
    if (!candidate) return { state: 'failed', detail: result?.status === 'failed' && result.reason === 'error'
      ? 'outline-read-failed' : result?.status === 'ok' && result.interrupted ? 'outline-interrupted' : 'outline-no-linked-entries' };

    const save = async (): Promise<Preparation> => {
      const latest = await metadata.getBookOutline!(folder, filename);
      if (latest !== null) return stored(latest);
      if (readMany) await readMany([], sourceRevision);
      const initialized = await metadata.initializeBookOutline!(folder, filename, candidate);
      return stored(initialized ? candidate : await metadata.getBookOutline!(folder, filename));
    };
    // Coordinate the final revision check and save with PDFit's page-edit commit.
    return ocr.withPageEdit ? ocr.withPageEdit(save) : save();
  }

  return async (book: Book, stage: 'ocr' | 'outline'): Promise<Preparation> => {
    try {
      return await (stage === 'ocr' ? prepareOcr(book) : prepareOutline(book));
    } catch (error) {
      if (stage === 'outline' && error instanceof OcrScanError && error.reason === 'source-changed') {
        return { state: 'failed', detail: 'outline-source-changed' };
      }
      return { state: 'failed', detail: `${stage}-source-unavailable` };
    }
  };
}
