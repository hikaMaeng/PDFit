import { isOcrScanActive, type OcrScanJob } from '../../common/protocol/ocr/scan.js';
import { parseBookOutlineEntries, type BookOutlineEntry } from '../../common/protocol/outlines/index.js';
import type { MetadataStore } from '../../shared/index.js';
import { buildOutlineFromSavedOcr } from '../book-bot/outlineOcr.js';
import type { BookBotPage, BookBotStore } from '../book-bot/types.js';
import type { OcrService, PageOcrResult } from '../ocr/ocrService.js';
import { OcrScanError } from '../ocr/ocrScan.js';

type Book = { folder: string; filename: string };
type Preparation = { state: 'waiting' | 'done' | 'failed'; done?: number; total?: number; detail?: string };
type ReadCachedPages = (pageIndices: number[]) => Promise<Array<PageOcrResult | null>>;

const TEXT_LAYER_LOOKAHEAD = 7;
const TEXT_LAYER_ATTEMPT_LIMIT = 32;
const TEXT_LAYER_MISS_LIMIT = 3;

function validOutline(value: unknown, pageCount: number): BookOutlineEntry[] | null {
  const entries = parseBookOutlineEntries(value);
  return entries?.some(({ page }) => page !== null) && entries.every(({ title, page }) =>
    title.trim() && !title.includes('\0') && (page === null || page <= pageCount)) ? entries : null;
}

async function outlineFromOcr(ocr: OcrService, book: Book, total: number, readCachedPages: ReadCachedPages): Promise<BookOutlineEntry[]> {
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
  // The shared outline builder and its matcher only use the store's page reader.
  const { entries } = await buildOutlineFromSavedOcr(book, filename.replace(/\.pdf$/i, ''), total, reader as BookBotStore);
  return entries;
}

export function createBatchPrepare(ocr: OcrService, metadata: MetadataStore) {
  const reportedOcrFailures = new Map<string, string>();
  let activeProgress: { key: string; id: string; done: number; total: number; processed: number;
    earlierSavedInRange: number; covered: Set<number> } | null = null;
  const lookahead = new Map<string, { attempted: Set<number>; misses: number }>();
  let lookaheadRunning = false;

  function trackScan(key: string, job: OcrScanJob, total: number, covered: Set<number>) {
    const earlierSavedInRange = [...covered].filter(page => page + 1 >= job.startPage && page + 1 <= (job.endPage ?? total)).length;
    activeProgress = { key, id: job.id, done: covered.size, total, processed: job.processedPages, earlierSavedInRange, covered };
  }

  function precheckTextLayer({ folder, filename }: Book, key: string, scanId: string, total: number, covered: Set<number>) {
    if (lookaheadRunning || !ocr.loadPageTextLayer) return;
    const job = ocr.scan?.get(folder, filename);
    const queue = job?.scanQueue;
    if (job?.id !== scanId || job.status !== 'running' || queue?.nextPage == null) return;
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
      // A scan also counts previously saved pages. Subtract those before estimating newly saved work.
      const added = Math.max(0, job.processedPages - activeProgress.processed - activeProgress.earlierSavedInRange);
      return { state: 'waiting', done: Math.min(activeProgress.total, activeProgress.done + added), total: activeProgress.total };
    }
    if (active && job.pageCount === null) return { state: 'waiting' };

    const total = active ? job.pageCount! : await ocr.pdfPageCount(folder, filename);
    if (!Number.isSafeInteger(total) || total < 1) return { state: 'failed', detail: 'ocr-invalid-page-count' };
    const { pages, blankPages } = await ocr.listScanPages(folder, filename);
    const covered = new Set([...pages, ...blankPages].filter(page => Number.isSafeInteger(page) && page >= 0 && page < total));
    const progress = { done: covered.size, total };
    if (active) {
      trackScan(key, job, total, covered);
      precheckTextLayer({ folder, filename }, key, job.id, total, covered);
      return { state: 'waiting', ...progress };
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
    const fromPdf = result?.status === 'ok' && !result.interrupted ? validOutline(result.entries, total) : null;
    const readCachedPages: ReadCachedPages = async indices => {
      if (readMany) return (await readMany(indices, sourceRevision)).pages;
      const pages = [];
      for (const index of indices) pages.push(await ocr.getCachedPage(folder, filename, index));
      return pages;
    };
    const candidate = fromPdf ?? validOutline(await outlineFromOcr(ocr, book, total, readCachedPages), total);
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
