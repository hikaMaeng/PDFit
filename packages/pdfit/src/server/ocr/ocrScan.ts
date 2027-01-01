import { randomUUID } from 'node:crypto';
import type { OcrScanJob } from '../../common/protocol/ocr/scan.js';
import { AiModelRequestError, safeModelBackend } from '../services/aiModelFailure.js';
import { LibraryOfflineError } from '../services/libraryVolume.js';
import type { WorkspaceMemoryCache } from '../services/workspaceMemoryCache.js';

export interface OcrDocument {
  folder: string;
  filename: string;
  sourcePath: string;
  cacheStamp: string;
  scanToken?: string;
  stamp: string;
}

export class OcrScanError extends Error {
  constructor(readonly reason: NonNullable<OcrScanJob['failure']>, message: string) {
    super(message);
  }
}

interface ScanOptions {
  memoryCache?: WorkspaceMemoryCache;
  resolveDocument(folder: string, filename: string, scan?: { signal: AbortSignal; trace: OcrScanTrace }): Promise<OcrDocument>;
  assertCurrent(document: OcrDocument): Promise<void>;
  prepare(document: OcrDocument, signal: AbortSignal, trace: OcrScanTrace): Promise<number>;
  listBlankPages?(document: OcrDocument, indexed: number[]): Promise<number[]>;
  listIndexedPages(document: OcrDocument, pageIndex?: number): Promise<number[]>;
  recognizePage(document: OcrDocument, pageIndex: number, trace: OcrScanTrace, signal: AbortSignal, automatic: boolean): Promise<void>;
  concurrency(): Promise<number>;
  log(message: string): void;
}

interface PageAttempt {
  page: number;
  attempt: number;
}

interface PageRetry extends PageAttempt {
  readyAt: number;
}

interface Registration {
  stamp: string;
  claim(page: number, token?: string): Promise<boolean>;
}

interface ScanOptionsForJob {
  registration?: Registration;
  token?: string;
  priorityPage?: number;
}

interface ScanState extends ScanOptionsForJob {
  settled: Promise<void>;
  resolve: () => void;
  key: string;
  folder: string;
  filename: string;
  job: OcrScanJob & { modelPages: NonNullable<OcrScanJob['modelPages']> };
  document: OcrDocument | null;
  sourceCheck?: Promise<void>;
  preparing: boolean;
  nextPage: number;
  skip?: Set<number>;
  retries: PageRetry[];
  activeRetries: number;
  lastWasRetry: boolean;
  retryTimer?: ReturnType<typeof setTimeout>;
  startedAt: number;
  pageWork: AbortController;
  invalidated?: true;
}

export type OcrScanService = ReturnType<typeof createOcrScan> | ReturnType<typeof coordinateScans>;
export type OcrScanTrace = (phase: string, details?: Record<string, unknown>) => void;

const RECENT_JOB_LIMIT = 100;
const PAGE_ATTEMPT_LIMIT = 4;
const PAGE_RETRY_DELAY_MS = 1_000;
const bookKey = (folder: string, filename: string) => JSON.stringify([folder, filename]);
function snapshot(job: OcrScanJob, state?: ScanState): OcrScanJob {
  const scanQueue = state && job.status === 'running' && job.pageCount !== null ? {
    nextPage: state.nextPage <= (job.endPage ?? job.pageCount) ? state.nextPage : null,
    retryPages: state.retries.map(({ page }) => page),
  } : undefined;
  return { ...job, activePages: [...job.activePages], modelPages: { ...job.modelPages }, scanQueue };
}

function errorFields(error: unknown) {
  if (!(error instanceof Error)) return { errorName: 'NonError' };
  const safeCode = (code: unknown) => typeof code === 'string' && /^[\w-]{1,80}$/.test(code) ? code : undefined;
  const modelError = error instanceof AiModelRequestError ? error : undefined;
  const { httpStatus, backend } = modelError ?? {};
  return {
    errorName: safeCode(error.name) ?? 'Error',
    errorCode: safeCode((error as NodeJS.ErrnoException).code),
    volumeFailure: error instanceof LibraryOfflineError ? error.volumeFailure : undefined,
    causeCode: safeCode((error.cause as NodeJS.ErrnoException | undefined)?.code),
    failureKind: modelError?.failureKind,
    httpStatus: httpStatus !== undefined && Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? httpStatus : undefined,
    backend: safeModelBackend(backend),
  };
}

/** One dispatcher per PDFit runtime, with a single rotating queue of documents. */
export function createOcrScan(options: ScanOptions) {
  const running = new Map<string, ScanState>();
  const ready = new Set<ScanState>();
  const recent = options.memoryCache?.namespace<string, OcrScanJob>('ocr-completed-scans') ?? new Map<string, OcrScanJob>();
  let active = 0;
  let pumping = false;
  let sourceChecks = Promise.resolve();

  function checkSource(state: ScanState, document: OcrDocument): Promise<void> {
    if (state.sourceCheck) return state.sourceCheck;
    // Pages admitted together for one PDF share a fresh check. Sequence checks
    // across PDFs so dispatch cannot flood the library volume guard.
    const check = sourceChecks.then(() => options.assertCurrent(document)).finally(() => {
      state.sourceCheck = undefined;
    });
    state.sourceCheck = check;
    sourceChecks = check.catch(() => undefined);
    return check;
  }

  // Runtime log contract in docs/api.md#document-scan.
  function log(event: string, state: ScanState, details?: Record<string, unknown>) {
    const { job } = state;
    options.log(`scan ${JSON.stringify({
      event, jobId: job.id, status: job.status, elapsedMs: Math.round(performance.now() - state.startedAt),
      ...details,
    })}`);
  }

  function finishIfIdle(state: ScanState) {
    const { job } = state;
    if (state.preparing || job.activePages.length || ready.has(state) || state.retries.length) return;
    clearTimeout(state.retryTimer);
    job.status = job.status === 'stopping' ? 'failed' : job.status === 'cancelling' ? 'cancelled' : 'completed';
    log('job.finished', state, { pageCount: job.pageCount, processedPages: job.processedPages, failure: job.failure, failedPage: job.failedPage });
    if (running.get(state.key) === state) running.delete(state.key);
    state.resolve();
    if (state.invalidated) return;
    recent.set(state.key, job);
    if (recent.size > RECENT_JOB_LIMIT) {
      const oldest = recent.keys().next();
      if (!oldest.done) recent.delete(oldest.value);
    }
  }

  function scheduleNext(state: ScanState) {
    if (state.job.status !== 'running') return;
    // A single outstanding page keeps the durable cursor ordered and leaves
    // capacity for interactive scans when the selected model supports it.
    if (state.registration && state.job.activePages.length) return;
    // Start the selected page alone so parallel index lookups cannot overtake it.
    if (state.priorityPage && state.job.activePages.includes(state.priorityPage)) return;
    while (state.skip?.has(state.nextPage)) state.nextPage++;
    clearTimeout(state.retryTimer);
    state.retryTimer = undefined;
    const retry = state.retries[0];
    const delay = retry && retry.readyAt - performance.now();
    if (state.nextPage <= (state.job.endPage ?? state.job.pageCount!) || (delay !== undefined && delay <= 0)) {
      ready.add(state);
    } else if (delay !== undefined) {
      state.retryTimer = setTimeout(() => {
        state.retryTimer = undefined;
        scheduleNext(state);
        void pump();
      }, Math.ceil(delay));
    }
  }

  function stopDispatch(state: ScanState) {
    ready.delete(state);
    state.retries.length = 0;
    clearTimeout(state.retryTimer);
    state.retryTimer = undefined;
    state.pageWork.abort();
  }

  function recordFailure(state: ScanState, page: number, phase: string, phaseMs: number, error: unknown, attempt?: number) {
    const { job } = state;
    const diagnostics = errorFields(error);
    const reason = error instanceof OcrScanError ? error.reason : 'error';
    const jobFatal = attempt === undefined || phase === 'source-check' || phase === 'verify-source'
      || phase === 'claim-page' || reason === 'source-changed' || (reason === 'unavailable' && !state.registration);
    const stopsDispatch = job.status === 'running' && jobFatal;
    let retryDelayMs: number | undefined;
    let retryExhausted = false;
    if (stopsDispatch) {
      job.status = 'stopping';
      job.failure = reason;
      job.failedPage = page;
      stopDispatch(state);
    } else if (job.status === 'running' && !jobFatal && attempt !== undefined) {
      retryExhausted = !!state.registration || attempt >= PAGE_ATTEMPT_LIMIT;
      if (!retryExhausted && diagnostics.failureKind !== 'request-invalid' && diagnostics.failureKind !== 'output-limit') {
        const backOff = diagnostics.failureKind === 'model-unavailable' || diagnostics.failureKind === 'transient-transport';
        retryDelayMs = backOff ? PAGE_RETRY_DELAY_MS * 2 ** (attempt - 1) : PAGE_RETRY_DELAY_MS;
        const retry = { page, attempt: attempt + 1, readyAt: performance.now() + retryDelayMs };
        const later = state.retries.findIndex(other => other.readyAt > retry.readyAt);
        if (later === -1) state.retries.push(retry);
        else state.retries.splice(later, 0, retry);
      }
    }
    const retryScheduled = retryDelayMs !== undefined;
    log('work.failed', state, { page, attempt, phase, phaseMs, reason, stopsDispatch, retryScheduled, retryDelayMs, retryExhausted, activePages: job.activePages, ...diagnostics });
    return retryScheduled;
  }

  async function runPage(state: ScanState, document: OcrDocument, { page, attempt }: PageAttempt) {
    const { job } = state;
    const started = performance.now();
    let phase = 'index-lookup';
    let phaseStarted = started;
    let outcome = 'skipped-after-stop';
    const trace: OcrScanTrace = (next, details) => {
      if (next === 'vision-queued') job.modelPages[page] = 'queued';
      else if (next === 'vision-request') job.modelPages[page] = 'running';
      else if (next === 'persist-queued') delete job.modelPages[page];
      const now = performance.now();
      log('page.phase', state, { page, attempt, phase: next, previousPhase: phase, previousPhaseMs: Math.round(now - phaseStarted), ...details });
      phase = next;
      phaseStarted = now;
    };
    try {
      const indexed = await options.listIndexedPages(document, page - 1);
      if (job.status !== 'running') return;
      if (indexed.length) {
        trace('source-check');
        await checkSource(state, document);
        if (job.status !== 'running') return;
      } else {
        // New OCR results check the source under the write queue. See docs/api.md#document-scan.
        await options.recognizePage(document, page - 1, trace, state.pageWork.signal, !!state.registration);
      }
      job.processedPages += 1;
      outcome = indexed.length ? 'already-indexed' : 'processed';
    } catch (error) {
      if (error === state.pageWork.signal.reason && state.pageWork.signal.aborted) {
        outcome = 'aborted';
        return;
      }
      const retryScheduled = recordFailure(state, page, phase, Math.round(performance.now() - phaseStarted), error, attempt);
      outcome = retryScheduled ? 'retry-queued' : 'failed';
    } finally {
      // Advance the durable cursor only after this attempt settled. Individual
      // unreadable pages are best-effort, but a cancelled or fatal attempt is not consumed.
      if (state.registration && job.status === 'running') {
        try {
          if (!await state.registration.claim(page, state.token)) throw new Error('Registration no longer owns this page.');
        } catch (error) { recordFailure(state, page, 'claim-page', 0, error); }
      }
      delete job.modelPages[page];
      job.activePages.splice(job.activePages.indexOf(page), 1);
      if (attempt > 1) state.activeRetries -= 1;
      active -= 1;
      log('page.finished', state, { page, attempt, outcome, phase, phaseMs: Math.round(performance.now() - phaseStarted), pageMs: Math.round(performance.now() - started), active });
      scheduleNext(state);
      finishIfIdle(state);
      void pump();
    }
  }

  async function pump() {
    if (pumping || !ready.size) return;
    pumping = true;
    try {
      const concurrency = await options.concurrency().catch(() => 1);
      while (active < concurrency) {
        // Give a newly ready book a slot as soon as an admitted page finishes.
        // The Set preserves round-robin order when books have the same number in flight.
        let state: ScanState | undefined;
        for (const candidate of ready) {
          if (!state || candidate.job.activePages.length < state.job.activePages.length) state = candidate;
        }
        if (!state) break;
        const { job } = state;
        ready.delete(state);
        const hasFresh = state.nextPage <= (job.endPage ?? job.pageCount!);
        const retry = state.retries[0];
        // Give fresh pages a turn between retries. Once all first attempts are
        // dispatched, the remaining retries can use all available slots.
        const useRetry = retry !== undefined && retry.readyAt <= performance.now() &&
          (!hasFresh || (!state.lastWasRetry && state.activeRetries === 0));
        if (!hasFresh && !useRetry) {
          scheduleNext(state);
          continue;
        }
        let work: PageAttempt;
        if (useRetry) work = state.retries.shift()!;
        else if (state.priorityPage && state.skip && !state.skip.has(state.priorityPage)) {
          work = { page: state.priorityPage, attempt: 1 };
          state.skip.add(work.page);
        } else work = { page: state.nextPage++, attempt: 1 };
        state.lastWasRetry = useRetry;
        if (useRetry) state.activeRetries += 1;
        job.activePages.push(work.page);
        active += 1;
        scheduleNext(state);
        log('page.dispatched', state, { page: work.page, attempt: work.attempt, phase: 'index-lookup', active, concurrency });
        void runPage(state, state.document!, work);
      }
    } finally {
      pumping = false;
    }
  }

  async function prepare(state: ScanState) {
    const { job } = state;
    let phase = 'resolve-document';
    let phaseStarted = performance.now();
    try {
      const document = await options.resolveDocument(state.folder, state.filename, {
        signal: state.pageWork.signal,
        trace: (step, details) => log('job.preparing', state, { phase, step, ...details }),
      });
      if (job.status !== 'running') return;
      if (state.registration && state.registration.stamp !== document.stamp) {
        throw new OcrScanError('source-changed', 'The registered PDF changed.');
      }
      phase = 'prepare-document';
      phaseStarted = performance.now();
      log('job.preparing', state, { phase });
      job.pageCount = await options.prepare(document, state.pageWork.signal,
        (step, details) => log('job.preparing', state, { phase, step, ...details }));
      if (job.status !== 'running') return;
      if (state.registration && job.startPage > job.pageCount) return;
      if (job.startPage > job.pageCount) throw new Error(`Start page is outside 1..${job.pageCount}.`);
      if (job.endPage !== undefined && (job.endPage < job.startPage || job.endPage > job.pageCount)) throw new Error('Invalid end page.');
      if (state.priorityPage) {
        if (state.priorityPage > job.pageCount) throw new Error('Invalid priority page.');
        phase = 'index-lookup';
        const saved = await options.listIndexedPages(document);
        const blanks = await options.listBlankPages?.(document, saved) ?? [];
        if (job.status !== 'running') return;
        state.skip = new Set([...saved, ...blanks].map(index => index + 1));
      }
      state.document = { ...document, ...(state.token && { scanToken: state.token }) };
      log('job.ready', state, { pageCount: job.pageCount });
      scheduleNext(state);
    } catch (error) {
      if (state.pageWork.signal.aborted && error === state.pageWork.signal.reason) return;
      recordFailure(state, job.startPage, phase, Math.round(performance.now() - phaseStarted), error);
    } finally {
      state.preparing = false;
      finishIfIdle(state);
      void pump();
    }
  }

  function get(folder: string, filename: string): OcrScanJob | null {
    const key = bookKey(folder, filename);
    const state = running.get(key);
    const job = state?.job ?? recent.get(key);
    return job ? snapshot(job, state) : null;
  }

  let stopped = false;
  function start(folder: string, filename: string, startPage: number, endPage?: number, id?: string,
    { registration, token, priorityPage }: ScanOptionsForJob = {}): OcrScanJob {
    const key = bookKey(folder, filename);
    if (stopped) throw new Error('Workspace closed');
    const existing = running.get(key);
    if (existing) return snapshot(existing.job, existing);
    const previous = recent.get(key);
    if (id && previous?.id === id) return snapshot(previous);
    const job: ScanState['job'] = {
      id: id ?? randomUUID(), status: 'running', startPage, ...(endPage !== undefined && { endPage }),
      pageCount: null, activePages: [], modelPages: {}, processedPages: 0,
    };
    let resolve!: () => void;
    const settled = new Promise<void>(done => { resolve = done; });
    const state: ScanState = { registration, token, priorityPage, settled, resolve, key, folder, filename, job, document: null, preparing: true, nextPage: startPage, retries: [],
      activeRetries: 0, lastWasRetry: false, startedAt: performance.now(), pageWork: new AbortController() };
    recent.delete(key);
    running.set(key, state);
    log('job.started', state, { folder, filename, startPage, automatic: !!registration, phase: 'resolve-document' });
    void prepare(state);
    return snapshot(job);
  }

  return {
    get,
    stop() {
      stopped = true;
      for (const state of running.values()) {
        state.job.status = 'cancelling';
        stopDispatch(state);
        finishIfIdle(state);
      }
    },
    invalidate(folder: string, filename: string) {
      const key = bookKey(folder, filename);
      recent.delete(key);
      const state = running.get(key);
      if (!state) return;
      running.delete(key);
      state.invalidated = true;
      state.job.status = 'cancelling';
      stopDispatch(state);
      finishIfIdle(state);
    },
    start,
    startMissing(folder: string, filename: string, priorityPage: number) {
      return start(folder, filename, 1, undefined, undefined, { priorityPage });
    },
    async waitForJob(folder: string, filename: string, id: string) {
      const state = running.get(bookKey(folder, filename));
      if (!state || state.job.id !== id) return get(folder, filename);
      await state.settled;
      return snapshot(state.job);
    },
    async runRegistration(folder: string, filename: string, startPage: number, registration: Registration) {
      const key = bookKey(folder, filename);
      // A manual range already in flight may cover only part of the book.
      while (running.has(key)) await running.get(key)!.settled;
      start(folder, filename, startPage, undefined, undefined, { registration });
      await running.get(key)?.settled;
      return get(folder, filename);
    },
    cancel(folder: string, filename: string, id: string): OcrScanJob | null {
      const state = running.get(bookKey(folder, filename));
      if (state?.job.id === id && state.job.status === 'running') {
        state.job.status = 'cancelling';
        stopDispatch(state);
        log('job.cancelling', state, { activePages: state.job.activePages });
        finishIfIdle(state);
      }
      return get(folder, filename);
    },
    async listPages(folder: string, filename: string): Promise<number[]> {
      return options.listIndexedPages(await options.resolveDocument(folder, filename));
    },
  };
}

// All entry points (reader and registration) use the same claim.
// Keep the synchronous dispatcher private to this process, including its timers.
export function coordinateScans(local: ReturnType<typeof createOcrScan>, ledger: import('../postgres/ocrRuns.js').OcrRuns,
  log: (message: string) => void) {
  async function begin(folder: string, filename: string, startPage: number, endPage?: number, id?: string, options: ScanOptionsForJob = {}) {
    const { job, token } = await ledger.acquire(folder, filename, startPage, endPage, id);
    if (!token) return { job, completion: null };
    const current = local.get(folder, filename);
    if (current && ['running','stopping','cancelling'].includes(current.status)) local.invalidate(folder, filename);
    const started = local.start(folder, filename, startPage, endPage, job.id, { ...options, token });
    let publishing: Promise<void> | undefined;
    const timer = setInterval(() => {
      const progress = local.get(folder, filename);
      if (publishing || progress?.id !== job.id) return;
      publishing = ledger.publish(folder, filename, token, progress, false).then(confirmed => {
        if (!confirmed || confirmed.status === 'cancelling') local.cancel(folder, filename, job.id);
      }).catch(() => {
        log('Could not verify scan ownership ' + job.id);
        local.cancel(folder, filename, job.id);
      }).finally(() => { publishing = undefined; });
    }, 2000);
    timer.unref();
    const completion = local.waitForJob(folder, filename, job.id).then(async result => {
      clearInterval(timer);
      await publishing;
      if (!result || result.id !== job.id) return null;
      return ledger.publish(folder, filename, token, result, true);
    }).catch(() => { log('Could not record scan completion ' + job.id); return null; });
    return { job: started, completion };
  }
  return {
    invalidate: local.invalidate, listPages: local.listPages, stop: local.stop,
    get: (folder: string, filename: string) => ledger.get(folder, filename),
    async startMissing(folder: string, filename: string, priorityPage: number) {
      return (await begin(folder, filename, 1, undefined, undefined, { priorityPage })).job;
    },
    async start(folder: string, filename: string, startPage: number, endPage?: number, id?: string) {
      return (await begin(folder, filename, startPage, endPage, id)).job;
    },
    async runRegistration(folder: string, filename: string, startPage: number, registration: Registration) {
      return (await begin(folder, filename, startPage, undefined, undefined, { registration })).completion;
    },
    async cancel(folder: string, filename: string, id: string) {
      const job = await ledger.cancel(folder, filename, id);
      if (job?.id === id && job.status === 'cancelling') local.cancel(folder, filename, id);
      return job;
    },
  };
}
