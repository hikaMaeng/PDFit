import { isOcrScanActive, type OcrScanJob, type OcrScanPages, type SpeechPageProgress } from '../../common/protocol/ocr/scan.js';
import { scheduleVisiblePoll } from './visiblePoll.js';
import { changeOcrScan, getOcrScan, listOcrScanPages, type OcrScanBook } from '../api/ocr.js';

const ACTIVE_POLL_MS = 750;
const IDLE_POLL_MS = 5_000;

export type SavedScanPages = ReadonlyMap<number, 'saved' | 'blank'>;

function savedPageStatuses({ pages, blankPages }: OcrScanPages): SavedScanPages {
  const statuses = new Map<number, 'saved' | 'blank'>();
  for (const page of pages) statuses.set(page, 'saved');
  for (const page of blankPages) statuses.set(page, 'blank');
  return statuses;
}

export type ScanPageJob = Pick<OcrScanJob, 'status' | 'endPage' | 'pageCount' | 'scanQueue' | 'modelPages'>;
export interface PageStatusSnapshot {
  pages: SavedScanPages | null;
  job: ScanPageJob | null;
  speech: ReadonlyMap<number, SpeechPageProgress> | null;
}

interface ScanWorkload {
  jobId: string;
  startedAt: number;
  total: number;
  unfinished: Set<number>;
  millisecondsPerPage: number;
}

class OcrScanModel {
  private version = 0;
  private controlsVersion = 0;
  private pageStatus: PageStatusSnapshot = { pages: null, job: null, speech: null };
  private speech = new Map<number, SpeechPageProgress>();
  private pageJobKey = 'null';
  private readonly listeners = new Set<() => void>();
  private cancelPoll?: () => void;
  private pagesTimer: ReturnType<typeof setTimeout> | undefined;
  private requestVersion = 0;
  private refreshingJob = false;
  private currentJob: OcrScanJob | null = null;
  private changePending: 'start' | 'cancel' | null = null;
  private requestFailed = false;
  private savedPages: SavedScanPages | null = null;
  private firstMissing = 1;
  private awaitingFinalPages = false;
  private pagesPending = false;
  private pagesChanged = false;
  private pagesRequestFailed = false;
  private lastPagesRequest = 0;
  private pagesViewers = 0;
  private scanStart: { jobId: string; startedAt: number; pages: SavedScanPages } | null = null;
  private workload: ScanWorkload | null = null;

  constructor(readonly book: OcrScanBook) {}

  get job() { return this.currentJob; }
  get pending() { return this.changePending; }
  get failed() { return this.requestFailed; }
  get pages() { return this.savedPages; }
  get pagesFailed() { return this.pagesRequestFailed; }
  getVersion = () => this.version;
  getControlsVersion = () => this.controlsVersion;
  getPageStatus = () => this.pageStatus;

  firstUnscannedPage(pageCount: number): number | null {
    return this.pages && !this.pagesFailed && !this.awaitingFinalPages && this.firstMissing <= pageCount ? this.firstMissing : null;
  }

  get scanProgress() {
    const workload = this.workload;
    if (!workload || workload.total === 0) return null;

    const { total, unfinished, millisecondsPerPage } = workload;
    const percent = Math.floor(100 * (total - unfinished.size) / total);
    const job = this.job;
    const queue = job?.scanQueue;
    if (job?.status !== 'running' || !queue || millisecondsPerPage === 0) return { percent, remainingSeconds: 0 };

    const inFlight = new Set([...job.activePages, ...queue.retryPages]);
    let remaining = 0;
    for (const page of unfinished) {
      if (inFlight.has(page) || (queue.nextPage !== null && page >= queue.nextPage)) remaining += 1;
    }
    return { percent, remainingSeconds: Math.ceil(millisecondsPerPage * remaining / 1_000) };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      void this.refreshPages();
      void this.refresh();
    }
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        this.cancelPoll?.();
        clearTimeout(this.pagesTimer);
        this.pagesTimer = undefined;
        this.pagesChanged = false;
      }
    };
  };

  private emit(pagesOnly = false) {
    this.version += 1;
    if (!pagesOnly || this.workload) this.controlsVersion += 1;
    // Ignore job activity that cannot change a page marker, e.g. the progress counter.
    const pages = this.pagesFailed ? null : this.pages;
    const active = !this.failed && this.pending !== 'start' && isOcrScanActive(this.job) ? this.job : null;
    const job = active && { status: active.status, endPage: active.endPage, pageCount: active.pageCount,
      scanQueue: active.scanQueue, modelPages: active.modelPages };
    const key = JSON.stringify(job);
    const speech = this.pagesFailed ? null : this.speech;
    if (pages !== this.pageStatus.pages || key !== this.pageJobKey || speech !== this.pageStatus.speech) {
      this.pageStatus = { pages, job, speech };
      this.pageJobKey = key;
    }
    this.listeners.forEach((listener) => listener());
  }

  private schedule() {
    this.cancelPoll?.();
    if (this.listeners.size) {
      this.cancelPoll = scheduleVisiblePoll(() => void this.refresh(), isOcrScanActive(this.job) ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    }
  }

  // see apps/pdfit/docs/usage.md#document-scan
  private updateWorkload(pages: SavedScanPages | null) {
    const job = this.job;
    if (!job || job.pageCount === null || !pages) return;
    const now = performance.now();
    if (!this.workload) {
      const start = this.scanStart;
      const queue = job.scanQueue;
      if (!start && !queue) return;
      const indexed = start?.pages ?? pages;
      const unfinished = new Set<number>();
      const first = start ? job.startPage : queue?.nextPage;
      for (let page = first ?? job.pageCount + 1; page <= (job.endPage ?? job.pageCount); page += 1) {
        if (!indexed.has(page - 1)) unfinished.add(page);
      }
      if (!start) {
        for (const page of [...job.activePages, ...(queue?.retryPages ?? [])]) {
          if (!indexed.has(page - 1)) unfinished.add(page);
        }
      }
      this.workload = { jobId: job.id, startedAt: start?.startedAt ?? now, total: unfinished.size, unfinished, millisecondsPerPage: 0 };
      this.scanStart = null;
    }

    const { unfinished, total, startedAt } = this.workload;
    const previous = unfinished.size;
    for (const page of unfinished) {
      if (pages.has(page - 1)) unfinished.delete(page);
    }
    if (previous === unfinished.size) return;
    this.workload.millisecondsPerPage = (now - startedAt) / (total - unfinished.size);
  }

  private setJob(job: OcrScanJob | null) {
    if (this.workload?.jobId !== job?.id) this.workload = null;
    if (this.scanStart?.jobId !== job?.id) this.scanStart = null;
    this.currentJob = job;
    if (this.scanStart) this.updateWorkload(this.pages ?? this.scanStart.pages);
  }

  refresh = async () => {
    if (this.pending || this.refreshingJob) return;
    this.cancelPoll?.();
    if ((this.pagesViewers > 0 || isOcrScanActive(this.job)) && !this.pagesPending
      && Date.now() - this.lastPagesRequest >= IDLE_POLL_MS) void this.refreshPages();
    this.refreshingJob = true;
    const request = ++this.requestVersion;
    try {
      const { job } = await getOcrScan(this.book);
      if (request !== this.requestVersion) return;
      const previous = this.job;
      const checkPages = previous?.id !== job?.id || previous?.status !== job?.status || previous?.processedPages !== job?.processedPages;
      if (previous?.id === job?.id && previous?.status === job?.status && previous?.activePages.join() === job?.activePages.join()
        && JSON.stringify(previous?.scanQueue) === JSON.stringify(job?.scanQueue)
        && JSON.stringify(previous?.modelPages) === JSON.stringify(job?.modelPages)
        && previous?.pageCount === job?.pageCount && previous?.processedPages === job?.processedPages
        && previous?.startPage === job?.startPage && previous?.endPage === job?.endPage && previous?.failure === job?.failure && previous?.failedPage === job?.failedPage && !this.failed) return;
      this.setJob(job);
      // Don't briefly offer another scan using the list from before the last page was saved.
      if (checkPages && !isOcrScanActive(job)) this.awaitingFinalPages = true;
      if (checkPages || (job?.scanQueue && !this.workload)) void this.refreshPages();
      this.requestFailed = false;
      this.emit();
    } catch {
      if (request !== this.requestVersion || this.failed) return;
      this.requestFailed = true;
      this.emit();
    } finally {
      if (request === this.requestVersion) {
        this.refreshingJob = false;
        this.schedule();
      }
    }
  };

  refreshStatus = () => Promise.all([this.refreshPages(), this.refresh()]);

  refreshPages = async () => {
    if (this.pagesPending) {
      this.pagesChanged = true;
      return;
    }
    clearTimeout(this.pagesTimer);
    this.pagesTimer = undefined;
    this.pagesPending = true;
    this.lastPagesRequest = Date.now();
    try {
      const result = await listOcrScanPages(this.book);
      const saved = savedPageStatuses(result);
      const confirmed = this.awaitingFinalPages && !this.pagesChanged;
      if (confirmed) this.awaitingFinalPages = false;
      const speech = result.speechPages ?? [];
      const speechChanged = speech.length !== this.speech.size || speech.some(({ pageIndex, ready, total }) => {
        const prior = this.speech.get(pageIndex);
        return prior?.ready !== ready || prior.total !== total;
      });
      if (speechChanged) this.speech = new Map(speech.map(row => [row.pageIndex, row]));
      const previous = this.pages;
      const workload = this.workload;
      this.updateWorkload(saved);
      if (!this.pagesFailed && previous?.size === saved.size && [...saved].every(([page, status]) => previous.get(page) === status)) {
        if (this.workload !== workload) this.emit();
        else if (speechChanged || confirmed) this.emit(true);
        return;
      }
      this.savedPages = saved;
      // Stored indexes are zero-based. Both text and confirmed blank pages count.
      this.firstMissing = 1;
      while (saved.has(this.firstMissing - 1)) this.firstMissing += 1;
      this.pagesRequestFailed = false;
      this.emit(true);
    } catch {
      if (this.pagesFailed) return;
      this.pagesRequestFailed = true;
      this.emit(true);
    } finally {
      this.pagesPending = false;
      if (this.pagesChanged) {
        this.pagesChanged = false;
        void this.refreshPages();
      }
    }
  };

  refreshOnActivity(pagesOnly: boolean) {
    if (!this.listeners.size) return;
    const trackPages = this.pagesViewers > 0 || isOcrScanActive(this.job);
    if (!pagesOnly) {
      if (trackPages) void this.refreshStatus();
      else void this.refresh();
    } else if (trackPages && !this.pagesTimer) {
      this.pagesTimer = setTimeout(() => void this.refreshPages(), ACTIVE_POLL_MS);
    }
  }

  watchPages() {
    this.pagesViewers += 1;
    void this.refreshStatus();
    return () => { this.pagesViewers -= 1; };
  }

  async change(change: { startPage: number; priorityPage?: number } | { id: string }) {
    if (this.pending) return;
    this.cancelPoll?.();
    this.requestVersion += 1;
    this.refreshingJob = false;
    this.changePending = 'id' in change ? 'cancel' : 'start';
    this.requestFailed = false;
    this.emit();
    try {
      // A slow page-status request must not stop the scan from starting.
      const indexed = 'startPage' in change
        ? await listOcrScanPages(this.book, AbortSignal.timeout(ACTIVE_POLL_MS)).then(savedPageStatuses, () => null)
        : null;
      const startedAt = performance.now();
      const { job } = await changeOcrScan(this.book, change);
      if ('startPage' in change && job?.pageCount === null && job.id !== this.job?.id && indexed) {
        this.scanStart = { jobId: job.id, startedAt, pages: indexed };
      }
      this.setJob(job);
    } catch {
      this.requestFailed = true;
    } finally {
      this.changePending = null;
      this.emit();
      this.schedule();
    }
  }
}

const models = new Map<string, OcrScanModel>();

export function getOcrScanModel(folder: string, filename: string, revision?: string) {
  const key = JSON.stringify([folder, filename]);
  let model = models.get(key);
  if (!model || model.book.revision !== revision) {
    model = new OcrScanModel({ folder, filename, revision });
    models.set(key, model);
  }
  return model;
}

export function refreshExistingOcrScan({ folder, filename }: OcrScanBook, pagesOnly = false) {
  models.get(JSON.stringify([folder, filename]))?.refreshOnActivity(pagesOnly);
}
