import { pageRevision } from './pageRevision.js';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import timers from 'node:timers/promises';
import { DEFAULT_TASK_PRIORITY, INTERACTIVE_TASK_PRIORITY, type TaskEnvelope, type TaskOutcome } from '../tasks/taskProtocol.js';
import type { PeriodicTaskDefinition, PlannedTask, TaskSubmitOutcome } from '../tasks/taskScheduler.js';
import type { BookmarkOcr, BookmarkRecord } from '../../common/protocol/bookmarks/index.js';
import type { PageTextRect, PageTextTaskPayload, PageTextTaskResult, PageTextWorkerResult, PdfInspection } from './pdfPageTextTask.worker.js';
import { isUntrustedTextLayer } from '../../common/ocr/textLayerQuality.js';
import { meaningfulLength } from './pdfPageTextTask.worker.js';
import { createVisionBackoff, recognizeImageDocument, visionOcrConcurrency, type VisionImageType, type VisionOcrServer } from './visionOcr.js';
import { AI_MODEL_PRIORITY } from '../services/aiModelRequest.js';
import { LIBRARY_VOLUME_COOLDOWN_MS, LibraryOfflineError } from '../services/libraryVolume.js';
import type { WorkspaceMemoryCache } from '../services/workspaceMemoryCache.js';
import type { AiModelProgress } from '../../common/protocol/ai-model/index.js';
import type { PageOcrResult } from '../../common/protocol/ocr/index.js';
import type { ClipOcrChange, PageOcrChange } from '../../common/protocol/ocr/change.js';
import type { OcrScanPages } from '../../common/protocol/ocr/scan.js';
import { thumbnailIdentityHash } from '../thumbnails/thumbnailStore.js';
import { restorePageOcrSearchIndex, type PageOcrSearchIndex } from './pageOcrSearchIndex.js';
import { coordinateScans, createOcrScan, OcrScanError, type OcrDocument, type OcrScanService, type OcrScanTrace } from './ocrScan.js';
import type { RegistrationScanStore } from '../../shared/index.js';
import { createRegistrationScans } from './registrationScans.js';
import { mapEditedPage, type PdfPageEditChange } from '../../common/protocol/pdf-page-edit/index.js';
import type { PageEditBook, PageEditSource } from '../pdf-page-edit/journal.js';
import { thumbnailSourceStamp } from '../thumbnails/thumbnailStore.js';
import type { OutlineTextRow } from '../../common/outlines/bookstoreOutline.js';
import type { PdfOutlineResult } from '../../common/outlines/pdfOutline.js';

import { parseSummary, type PageSummary, type SummaryPage, type SummaryStatus } from '../../common/protocol/ocr/summary.js';
import { parseStoredPageSpeechScript, type SpeechLineEdit, type StoredPageSpeechScript } from '../../common/protocol/ocr/speech.js';
import { speechAudioProfile, speechLineIds, type PageSpeechAudioCache } from '../page-speech/audioCache.js';
import { hasLegacySpeechBoundaries } from '../page-speech/prompt.js';

export const PAGE_TEXT_TASK_TYPE = 'page-text';
export const PAGE_TEXT_TASK_SCRIPT_URL = new URL(import.meta.url.endsWith('.ts') ? './pdfPageTextTask.worker.ts' : './pdfPageTextTask.worker.js', import.meta.url);
/** Above the periodic backlog, like an interactive thumbnail request. */
const INTERACTIVE_PRIORITY = INTERACTIVE_TASK_PRIORITY;
const PAGE_RENDER = { width: 1600, quality: 85, skipEmptyPage: true } as const;
/** A clip is re-rendered from the PDF for the vision model (at most 4x, so ~1600 px for a column-wide clip) instead of sending its screen capture. */
const CLIP_RENDER = { width: 1600, quality: 90 } as const;
/** Bumped when the text-layer rules change, so cached page results made under older rules are not served. */
const PAGE_CACHE_VERSION = 'v2';
// Bump when the rules for selecting narration text change.
const SPEECH_SCRIPT_VERSION = 3;
/** A waiting caller gives up after this long (queue wait plus the text task). */
const PAGE_TEXT_WAIT_MS = 10 * 60 * 1000;
const SCAN_SOURCE_RETRIES = 2;
const PENDING_BOOKMARKS_PER_PLAN = 200;

export type { OcrSource, PageOcrResult } from '../../common/protocol/ocr/index.js';

export type CachedPageOcrRecord = Omit<PageOcrResult, 'cached' | 'durationMs' | 'revision'> & { speech?: StoredPageSpeechScript; summary?: PageSummary };

export type SummarySource = SummaryStatus & {
  pages: { page: number; position: 'previous' | 'current' | 'next'; text: string }[];
};

function pageResult(record: CachedPageOcrRecord, stamp: string, cached: boolean, started: number): PageOcrResult {
  const { speech: _speech, summary: _summary, ...page } = record;
  return { ...page, revision: pageRevision(record, stamp), cached, durationMs: Date.now() - started };
}

/** Bookmark persistence the OCR service needs. Optional MetadataStore methods. */
export interface BookmarkOcrStore {
  listBookmarksWithOcrStatus(status: BookmarkOcr['status'], limit: number): Promise<BookmarkRecord[]>;
  getBookmark(id: string): Promise<BookmarkRecord | null>;
  setBookmarkOcr(id: string, ocr: Omit<BookmarkOcr, 'updatedAt'>, imageUrl?: string, attempt?: string | null): Promise<boolean>;
}

export interface OcrServiceOptions {
  catalog?: import('../postgres/readerCatalog.js').ReaderCatalog;
  catalogPath?(folder: string, filename: string): string;
  /** Absolute path of a local library file, or null when it does not exist. */
  resolveSourcePath(folder: string, filename: string, reportVolumeFailure?: boolean): Promise<string | null>;
  /** Reuse the stat that already checked whether the resolved file exists. */
  resolveStampedSource?(folder: string, filename: string, reportVolumeFailure: boolean):
    Promise<Pick<OcrDocument, 'sourcePath' | 'cacheStamp' | 'stamp'> | null>;
  /** File identity for the legacy cache name and for the library metadata row. */
  sourceStamps(sourcePath: string): Promise<{ cacheStamp: string; stamp: string }>;
  submit(task: PlannedTask<PageTextOcrPayload>): TaskSubmitOutcome;
  resolveVisionServer?: () => Promise<VisionOcrServer | null>;
  /** Directory for cached page results. */
  cacheRoot: string;
  memoryCache?: WorkspaceMemoryCache;
  speechAudio?: PageSpeechAudioCache;
  resolveSpeech?: import('../page-speech/router.js').PageSpeechOptions['resolveSpeech'];
  pageSearchIndex?: PageOcrSearchIndex;
  registrationScans?: RegistrationScanStore;
  bookmarks?: BookmarkOcrStore & {
    /** Absolute path of the saved clip image. */
    imagePath(bookmark: BookmarkRecord): string;
  };
  request?: typeof fetch;
  onBookmarkModelProgress?: () => void;
  onBookmarkChanged?: (change: ClipOcrChange) => void;
  onPageChanged?: (change: PageOcrChange) => void;
  recoverPageEdits?: () => Promise<void>;
  log?: (message: string) => void;
}

/** The queued payload: what the worker needs plus what the main thread needs afterwards. */
export interface PageTextOcrPayload extends PageTextTaskPayload {
  folder: string;
  filename: string;
  /** Set for a clip bookmark; the result is written to that bookmark. */
  bookmarkId?: string;
  bookmarkImageUrl?: string;
  bookmarkAttempt?: string | null;
  bookmarkSource?: { stamp: string; cacheStamp: string };
}

interface Waiter { resolve(result: PageTextWorkerResult): void; reject(error: Error): void }

export interface OcrService {
  withPageEdit<T>(work: () => Promise<T>): Promise<T>;
  remapPageEdit(book: PageEditBook, previous: PageEditSource, current: PageEditSource, change: PdfPageEditChange): Promise<void>;
  publishPageEdit(book: PageEditBook, current: PageEditSource): Promise<void>;
  definition: PeriodicTaskDefinition<PageTextOcrPayload, PageTextWorkerResult>;
  scan?: OcrScanService;
  hasVisionServer(): Promise<boolean>;
  registrations?: ReturnType<typeof createRegistrationScans>;
  listScanPages(folder: string, filename: string, mode?: 'display'): Promise<OcrScanPages>;
  bookmarkModelPhase(id: string): AiModelProgress | undefined;
  /** Marks the bookmark pending and queues it. Returns false for a non-local file. */
  enqueueBookmark(bookmark: BookmarkRecord): Promise<boolean>;
  /** Read an existing result for the current file stamp without starting OCR. */
  getCachedPage(folder: string, filename: string, pageIndex: number): Promise<PageOcrResult | null>;
  /** Read up to 32 cached results in request order. An empty list checks only the source revision. */
  getCachedPages?(folder: string, filename: string, pageIndices: readonly number[], expectedSourceRevision?: string): Promise<{
    sourceRevision: string; pages: Array<PageOcrResult | null>;
  }>;
  loadPageTextLayer(folder: string, filename: string, pageIndex: number,
    lockSource?: <T>(work: () => Promise<T>) => Promise<T>): Promise<PageOcrResult | null>;
  summarySource(page: SummaryPage): Promise<SummarySource>;
  saveSummary(page: SummaryPage, context: string, expected: string | null, sentences: string[], signal: AbortSignal): Promise<PageSummary>;
  getPageSpeechScript(folder: string, filename: string, pageIndex: number, revision: string): Promise<StoredPageSpeechScript | null>;
  savePageSpeechScript(folder: string, filename: string, pageIndex: number, revision: string,
    expected: string | null, sentences: string[] | null, lines?: SpeechLineEdit[]): Promise<StoredPageSpeechScript | null>;
  inspectPdf(folder: string, filename: string): Promise<PdfInspection>;
  readPdfOutline?(folder: string, filename: string, rows?: OutlineTextRow[]): Promise<PdfOutlineResult>;
  renderPageImage(folder: string, filename: string, pageIndex: number, maxEdge?: number): Promise<{
    jpegBase64: string; width: number; height: number; pageWidth: number; pageHeight: number;
  }>;
  pdfPageCount(folder: string, filename: string, reportVolumeFailure?: boolean): Promise<number>;
  readReferencePage(folder: string, filename: string, pageIndex: number, signal?: AbortSignal, cachedOnly?: boolean): Promise<string | null>;
  readPdfPageText(folder: string, filename: string, pageIndex: number, region?: PageTextTaskPayload['rect']): Promise<PageTextTaskResult>;
  savePageText(folder: string, filename: string, pageIndex: number, revision: string, text: string): Promise<PageOcrResult>;
  markPageBlank(folder: string, filename: string, pageIndex: number, revision: string | null): Promise<PageOcrResult>;
  deletePageText(folder: string, filename: string, pageIndex: number, revision: string): Promise<void>;
  /** Text of one page: cache, then text layer, then the vision model on a rendering. */
  recognizePage(folder: string, filename: string, pageIndex: number, onProgress?: (phase: AiModelProgress) => void,
    lockSource?: <T>(work: () => Promise<T>) => Promise<T>, rescan?: boolean | 'empty', signal?: AbortSignal): Promise<PageOcrResult>;
}

export function pageOcrCacheName(folder: string, filename: string, stamp: string, pageIndex: number): string {
  const hash = thumbnailIdentityHash(folder, filename);
  return `${hash}.${stamp}.p${pageIndex}.json`;
}

export function createOcrService(options: OcrServiceOptions): OcrService {
  const log = options.log ?? (() => undefined);
  const request = options.request ?? fetch;
  const pageSearchIndex = options.pageSearchIndex;
  const catalog = options.catalog;
  let restoringPageIndex: Promise<void> | undefined;

  function pageChanged({ folder, filename }: OcrDocument, { pageIndex, revision }: PageOcrResult, scan = false) {
    if (revision) options.onPageChanged?.({ folder, filename, pageIndex, revision, scan });
  }

  async function saveBookmarkOcr(store: BookmarkOcrStore, { id, folder, filename, imageUrl }: BookmarkRecord, value: Omit<BookmarkOcr, 'updatedAt'>, attempt?: string | null) {
    const saved = await store.setBookmarkOcr(id, value, imageUrl, attempt);
    if (saved) options.onBookmarkChanged?.({ id, folder, filename });
    return saved;
  }

  async function readCachedPage(cachePath: string, stamp: string, pageIndex: number): Promise<CachedPageOcrRecord | null> {
    try {
      const cached = JSON.parse(await fs.readFile(cachePath, 'utf8')) as (Omit<CachedPageOcrRecord, 'speech'> & {
        metadataStamp?: string; speech?: { version?: number };
      }) | null;
      if (typeof cached?.text !== 'string' || (cached.source !== 'text-layer' && cached.source !== 'vision'
        && cached.source !== 'ocr-search-index' && cached.source !== 'blank')) return null;
      if (cached.metadataStamp !== undefined && cached.metadataStamp !== stamp) return null;
      // Older builds could keep the blank source after a user supplied real text.
      const source = cached.source === 'blank' && cached.edited && cached.text.trim() ? 'ocr-search-index' : cached.source;
      const text = source === 'blank' ? '' : cached.text;
      const speechVersion = source === 'blank' ? undefined : cached.speech?.version;
      const speech = speechVersion === 2 || speechVersion === SPEECH_SCRIPT_VERSION ? parseStoredPageSpeechScript(cached.speech) : null;
      if (speechVersion === 2 && speech?.sentences && hasLegacySpeechBoundaries(cached.text, speech.sentences)) {
        speech.sentences = null;
      }
      const summary = parseSummary(cached.summary);
      const record = { text, source, ...(summary && { summary }), pageCount: cached.pageCount ?? null, pageIndex, ...(speech && { speech }) };
      return cached.edited === true ? { ...record, edited: true } : record;
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async function indexPage(folder: string, filename: string, stamp: string, result: PageOcrResult) {
    if (!catalog && pageSearchIndex && result.source !== 'none' && result.source !== 'blank' && (result.edited || result.text.trim())) {
      await pageSearchIndex.save(folder, filename, stamp, result.pageIndex, result.text)
        .catch(() => { restoringPageIndex = undefined; log('Could not index page OCR text.'); });
    }
  }

  /**
   * Callers waiting for a page-text task.
   *   key       task key (`page:<hash>:<stamp>:<index>`), unique per page and file state
   *   scope     this process
   *   lifetime  until the task settles or PAGE_TEXT_WAIT_MS passes
   *   bound     the task queue's capacity: a key is added only after the queue accepted it
   *   cleared   by onSettled (settled), the wait timer (timeout), or a rejected submit
   * Their payloads are re-planned so a periodic plan cannot drop a waited-for task.
   */
  const waiting = new Map<string, { task: PlannedTask<PageTextOcrPayload>; waiters: Waiter[]; timer: NodeJS.Timeout }>();
  const bookmarkModelPhases = new Map<string, AiModelProgress | null>();

  const resolveVision = () => options.resolveVisionServer?.().catch(() => null) ?? Promise.resolve(null);
  const visionBackoff = createVisionBackoff();
  const vision = async (image: { bytes: Buffer; type: VisionImageType }, priority: number, trace?: OcrScanTrace, signal?: AbortSignal, onProgress?: (phase: AiModelProgress) => void, pageOcr = false) => {
    trace?.('vision-config');
    const server = await resolveVision();
    signal?.throwIfAborted();
    if (!server) return null;
    const backoff = visionBackoff(server);
    await backoff.wait(signal, (providerBackoffMs) => {
      trace?.('vision-queued', { providerBackoffMs });
      onProgress?.('queued');
    });
    let startedAt: number | undefined;
    try {
      const document = await recognizeImageDocument(server, image, request, (phase, details) => {
        if (phase === 'vision-request') startedAt = performance.now();
        trace?.(phase, details);
      }, priority, signal, onProgress, pageOcr);
      backoff.settled(startedAt);
      return document;
    } catch (error) {
      backoff.settled(startedAt, error);
      throw error;
    }
  };

  async function finishBookmark(payload: PageTextOcrPayload, outcome: TaskOutcome<PageTextWorkerResult>) {
    const store = options.bookmarks;
    const id = payload.bookmarkId;
    if (!store || !id || bookmarkModelPhases.has(id)) return;
    bookmarkModelPhases.set(id, null);
    const matchingBookmark = async () => {
      const bookmark = await store.getBookmark(id);
      if (!bookmark || bookmark.pageDeleted || bookmark.pageIndex !== payload.pageIndex || bookmark.imageUrl !== payload.bookmarkImageUrl || !payload.bookmarkSource) return undefined;
      const current = await options.sourceStamps(payload.sourcePath);
      if (current.stamp === payload.bookmarkSource.stamp && current.cacheStamp === payload.bookmarkSource.cacheStamp) return bookmark;
    };
    const save = (value: Omit<BookmarkOcr, 'updatedAt'>) => persistPage(async () => {
      const bookmark = await matchingBookmark();
      if (bookmark) await saveBookmarkOcr(store, bookmark, value, payload.bookmarkAttempt ?? null);
    });
    try {
      if (!(await matchingBookmark())) return;
      if (!outcome.ok) throw new Error(outcome.error.message);
      const result = outcome.result;
      if (!('text' in result)) throw new Error('Missing clip OCR result.');
      const layerText = meaningfulLength(result.text) > 0 ? result.text : null;
      if (layerText !== null && !result.untrusted) {
        await save({ status: 'done', text: layerText, source: 'text-layer', error: null });
        return;
      }
      // No text, or a garbled hidden OCR layer: read the area with the vision model, from a
      // fresh high-resolution rendering, else from the saved screen capture.
      let image: { bytes: Buffer; type: VisionImageType };
      if (result.image) image = { bytes: Buffer.from(result.image.jpegBase64, 'base64'), type: 'image/jpeg' };
      else {
        const bookmark = await store.getBookmark(id);
        if (!bookmark) return;
        image = { bytes: await fs.readFile(store.imagePath(bookmark)), type: 'image/jpeg' };
      }
      const recognized = await vision(image, AI_MODEL_PRIORITY.background, undefined, undefined, (phase) => {
        bookmarkModelPhases.set(id, phase);
        options.onBookmarkModelProgress?.();
      });
      if (!recognized) {
        // Without a vision server a garbled layer still beats nothing.
        if (layerText !== null) await save({ status: 'done', text: layerText, source: 'text-layer', error: null });
        else await save({ status: 'unavailable', text: null, source: null, error: 'Select a default OCR model in AI settings.' });
        return;
      }
      await save({ status: 'done', text: recognized.text, source: 'vision', error: null });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`bookmark ${id} OCR failed: ${message}`);
      await save({ status: 'failed', text: null, source: null, error: message.slice(0, 500) }).catch(() => false);
    } finally {
      bookmarkModelPhases.delete(id);
      // A recapture may have superseded a queued task or a running vision request.
      const latest = await store.getBookmark(id).catch(() => null);
      if (latest?.ocr?.status === 'pending' && (latest.imageUrl !== payload.bookmarkImageUrl || latest.ocr.updatedAt !== payload.bookmarkAttempt)) {
        const next = await bookmarkPayload(latest).catch(() => null);
        if (next) options.submit({ key: `bookmark:${id}`, payload: next });
      }
    }
  }

  const definition: PeriodicTaskDefinition<PageTextOcrPayload, PageTextWorkerResult> = {
    type: PAGE_TEXT_TASK_TYPE,
    script: PAGE_TEXT_TASK_SCRIPT_URL,
    timeoutMs: 2 * 60 * 1000,
    async plan() {
      await options.recoverPageEdits?.().catch(() => log('Could not recover pending PDF page edits.'));
      if (catalog) await options.speechAudio?.clean?.().catch(() => log('Speech audio cleanup will retry.'));
      registrations?.wake();
      if (pageSearchIndex && !restoringPageIndex) {
        const restore = catalog ? catalog.importOnce('ocr-v2', importLegacyPages)
          : restorePageOcrSearchIndex(options.cacheRoot, PAGE_CACHE_VERSION, pageSearchIndex, persistPage);
        restoringPageIndex = restore.catch(() => {
          log('Could not restore the page OCR search index. The next plan will retry.');
          restoringPageIndex = undefined;
        });
      }
      const planned: PlannedTask<PageTextOcrPayload>[] = [];
      // Bookmarks left pending by a restart. Failed and unavailable ones wait for a retry.
      const pending = options.bookmarks ? await options.bookmarks.listBookmarksWithOcrStatus('pending', PENDING_BOOKMARKS_PER_PLAN).catch(() => []) : [];
      for (const bookmark of pending) {
        if (bookmarkModelPhases.has(bookmark.id)) continue;
        const payload = await bookmarkPayload(bookmark);
        if (payload) planned.push({ key: `bookmark:${bookmark.id}`, payload });
      }
      // Registration may have submitted page work while we looked up bookmarks.
      return [...waiting.values()].map((entry) => entry.task).concat(planned);
    },
    onSettled(task: TaskEnvelope<PageTextOcrPayload>, outcome) {
      const entry = waiting.get(task.key);
      if (entry) {
        waiting.delete(task.key);
        clearTimeout(entry.timer);
        for (const waiter of entry.waiters) {
          if (outcome.ok) waiter.resolve(outcome.result);
          else waiter.reject(new Error(outcome.error.message));
        }
      }
      // The vision step can take minutes: never hold the worker slot for it.
      if (task.payload.bookmarkId) void finishBookmark(task.payload, outcome);
    },
  };

  async function bookmarkPayload(bookmark: BookmarkRecord): Promise<PageTextOcrPayload | null> {
    if (bookmark.pageDeleted) return null;
    const sourcePath = await options.resolveSourcePath(bookmark.folder, bookmark.filename);
    if (!sourcePath) return null;
    const bookmarkSource = await options.sourceStamps(sourcePath).catch(() => null);
    if (!bookmarkSource) return null;
    const rect: PageTextRect = { ...bookmark.rect };
    return { sourcePath, pageIndex: bookmark.pageIndex, rect, render: CLIP_RENDER, folder: bookmark.folder, filename: bookmark.filename, bookmarkId: bookmark.id, bookmarkAttempt: bookmark.ocr?.updatedAt, bookmarkImageUrl: bookmark.imageUrl, bookmarkSource };
  }

  function cachedPagePath(document: OcrDocument, pageIndex: number) {
    return path.join(options.cacheRoot, pageOcrCacheName(document.folder, document.filename, `${PAGE_CACHE_VERSION}-${document.cacheStamp}`, pageIndex));
  }

  function cachedPage(document: OcrDocument, pageIndex: number) {
    if (catalog) return catalog.read(document, pageIndex);
    return readCachedPage(cachedPagePath(document, pageIndex), document.stamp, pageIndex);
  }

  async function cacheNames() {
    return fs.readdir(options.cacheRoot).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
  }

  // One scheduler pass imports old edits, blank markers and speech scripts.
  // Never enumerate this directory on a catalog-backed user request.
  async function importLegacyPages() {
    if (!catalog) return;
    const books = new Map((await catalog.listBooks()).map(book => [thumbnailIdentityHash(book.folder, book.filename), book]));
    const restored = await catalog.restoredPages();
    for (const name of await cacheNames()) {
      const match = /^([0-9a-f]{40})\.v2-(\d+)-(\d+)\.p(\d+)\.json$/.exec(name);
      if (!match) continue;
      const book = books.get(match[1]);
      const index = Number(match[4]);
      if (!book || index > 2147483647) continue;
      if (restored.has(JSON.stringify([book.folder, book.filename, book.stamp, index]))) continue;
      const [mtime, size] = book.stamp.split('-');
      if (size !== match[3] || Math.abs(Number(mtime) - Number(match[2])) > 1) continue;
      const record = await readCachedPage(path.join(options.cacheRoot, name), book.stamp, index);
      if (record) await catalog.write(book, book.stamp, index, record, true);
    }
  }

  // The scrollbar in every reader polls this directory. Share only the names
  // within this account. Batch decisions and page edits always enumerate afresh.
  let displayed: Set<string> | undefined;
  let pendingNames: Promise<Set<string>> | undefined;
  let changes: Map<string, boolean> | undefined;
  function displayNames() {
    if (displayed) return displayed;
    if (!pendingNames) {
      const delta = changes = new Map<string, boolean>();
      pendingNames = cacheNames().then(names => {
        const snapshot = new Set(names);
        for (const [name, added] of delta) {
          if (added) snapshot.add(name);
          else snapshot.delete(name);
        }
        displayed = snapshot;
        setTimeout(() => { displayed = undefined; }, 30_000).unref();
        return snapshot;
      }).finally(() => {
        changes = undefined;
        pendingNames = undefined;
      });
    }
    return pendingNames;
  }
  function recordCacheName(name: string, added: boolean) {
    changes?.set(name, added);
    if (added) displayed?.add(name);
    else displayed?.delete(name);
  }

  async function listCachedPageIndices({ folder, filename, cacheStamp }: OcrDocument, mode?: 'display') {
    const prefix = `${thumbnailIdentityHash(folder, filename)}.${PAGE_CACHE_VERSION}-${cacheStamp}.p`;
    const names = await (mode === 'display' ? displayNames() : cacheNames());
    const pages: number[] = [];
    for (const name of names) {
      if (!name.startsWith(prefix)) continue;
      const index = /^(\d+)\.json$/.exec(name.slice(prefix.length));
      if (index) pages.push(Number(index[1]));
    }
    return pages;
  }

  // A fallback from the search index has no corresponding cache row.
  const indexOnly = new WeakSet<CachedPageOcrRecord>();
  const stored = (value: CachedPageOcrRecord | null) => value && !indexOnly.has(value) ? value : null;
  async function savedPage(document: OcrDocument, pageIndex: number, verifyIndexSource = true): Promise<CachedPageOcrRecord | null> {
    const cached = await cachedPage(document, pageIndex);
    if (cached) return cached;
    const { folder, filename, stamp } = document;
    const text = await pageSearchIndex?.readPage?.(folder, filename, stamp, pageIndex);
    if (text == null) return null;
    if (!catalog && verifyIndexSource) await assertCurrent(document);
    const fallback: CachedPageOcrRecord = { text, source: 'ocr-search-index', pageIndex, pageCount: null };
    indexOnly.add(fallback);
    return fallback;
  }

  async function runPageText(key: string, payload: PageTextOcrPayload, priority: number): Promise<PageTextWorkerResult> {
    // Only a new extraction/render needs the PDF. Keep the path and symlink
    // checks at that boundary, including pending file moves.
    if (catalog) {
      if (payload.folder === undefined || !payload.filename || !options.resolveStampedSource) throw changedSource();
      const source = await options.resolveStampedSource(payload.folder, payload.filename, true);
      if (!source) throw Object.assign(new Error('File not found.'), { status: 404 });
      const book = await catalog.book({ folder: payload.folder, filename: payload.filename });
      if (!book || book.stamp !== source.stamp) throw changedSource();
      payload = { ...payload, sourcePath: source.sourcePath };
    }
    return new Promise((resolve, reject) => {
      const existing = waiting.get(key);
      if (existing) {
        existing.waiters.push({ resolve, reject });
        if (priority > (existing.task.priority ?? DEFAULT_TASK_PRIORITY)) {
          existing.task.priority = priority;
          options.submit(existing.task);
        }
        return;
      }
      const task = { key, payload, priority };
      const outcome = options.submit(task);
      if (outcome === 'full' || outcome === 'unknown-type') {
        reject(new Error(outcome === 'full' ? 'The background task queue is full; try again shortly.' : 'Background tasks are not running.'));
        return;
      }
      const timer = setTimeout(() => {
        const entry = waiting.get(key);
        if (!entry) return;
        waiting.delete(key);
        for (const waiter of entry.waiters) waiter.reject(new Error('Timed out waiting for the page text task.'));
      }, PAGE_TEXT_WAIT_MS);
      timer.unref?.();
      waiting.set(key, { task, waiters: [{ resolve, reject }], timer });
    });
  }

  async function resolveDocument(folder: string, filename: string, scan?: { signal: AbortSignal; trace: OcrScanTrace }, reportVolumeFailure = false): Promise<OcrDocument> {
    if (catalog && options.catalogPath) {
      scan?.signal.throwIfAborted();
      const book = await catalog.book({ folder, filename });
      if (!book) throw Object.assign(new Error('File not found.'), { status: 404 });
      return { folder, filename, sourcePath: options.catalogPath(folder, filename), stamp: book.stamp, cacheStamp: book.stamp };
    }
    for (let retry = 0; ; retry++) {
      scan?.signal.throwIfAborted();
      try {
        if (options.resolveStampedSource) {
          const source = await options.resolveStampedSource(folder, filename, !!scan || reportVolumeFailure);
          if (!source) throw Object.assign(new Error('File not found.'), { status: 404 });
          return { folder, filename, ...source };
        }
        const sourcePath = await options.resolveSourcePath(folder, filename, !!scan || reportVolumeFailure);
        if (!sourcePath) throw Object.assign(new Error('File not found.'), { status: 404 });
        return { folder, filename, sourcePath, ...await options.sourceStamps(sourcePath) };
      } catch (error) {
        if (!scan || !(error instanceof LibraryOfflineError) || retry >= SCAN_SOURCE_RETRIES) throw error;
        await waitForSource(scan.signal, scan.trace, retry, error);
      }
    }
  }

  const changedSource = () => Object.assign(new OcrScanError('source-changed', 'The PDF changed during page OCR.'), { status: 409 });

  async function assertCurrent(document: OcrDocument): Promise<void> {
    if (catalog) {
      if ((await catalog.book(document))?.stamp !== document.stamp) throw changedSource();
      return;
    }
    const current = await options.sourceStamps(document.sourcePath).catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return null;
      throw error;
    });
    if (current?.stamp !== document.stamp || current.cacheStamp !== document.cacheStamp) {
      throw changedSource();
    }
  }

  async function clearOldPageCaches(document: OcrDocument) {
    if (catalog) return;
    const prefix = `${thumbnailIdentityHash(document.folder, document.filename)}.`;
    const stamp = `${prefix}${PAGE_CACHE_VERSION}-${document.cacheStamp}.`;
    for (const name of await fs.readdir(options.cacheRoot).catch(() => [] as string[])) {
      if (name.startsWith(prefix) && !name.startsWith(stamp)) {
        await fs.rm(path.join(options.cacheRoot, name), { force: true });
        recordCacheName(name, false);
      }
    }
  }

  async function readPage(document: OcrDocument, pageIndex: number, background: boolean, trace?: OcrScanTrace, signal?: AbortSignal, onProgress?: (phase: AiModelProgress) => void, rescan = false, requireReliableText = false): Promise<{ result: PageOcrResult; sentences?: string[] }> {
    const started = Date.now();
    const { folder, filename, sourcePath, stamp, cacheStamp } = document;
    const cacheName = pageOcrCacheName(folder, filename, `${PAGE_CACHE_VERSION}-${cacheStamp}`, pageIndex);
    trace?.('page-cache-read');
    const cached = !rescan && (catalog ? await savedPage(document, pageIndex) : await cachedPage(document, pageIndex).catch(() => null));
    signal?.throwIfAborted();
    if (cached) return { result: pageResult(cached, stamp, true, started) };

    const key = `page:${cacheName.replace(/\.json$/, '')}`;
    const priority = background ? DEFAULT_TASK_PRIORITY : INTERACTIVE_PRIORITY;
    trace?.('page-text');
    const result = await runPageText(key, { sourcePath, pageIndex, render: PAGE_RENDER, folder, filename }, priority);
    signal?.throwIfAborted();
    if (!('text' in result)) throw new Error('Missing page OCR result.');
    if (result.emptyPage) return { result: pageResult({ text: '', source: 'blank', pageIndex, pageCount: result.pageCount }, stamp, false, started) };
    let sentences: string[] | undefined;
    let text = result.text;
    let source: PageOcrResult['source'] = 'text-layer';
    const hasLayerText = meaningfulLength(text) > 0;
    if (!hasLayerText || result.untrusted) {
      const recognized = result.image ? await vision({ bytes: Buffer.from(result.image.jpegBase64, 'base64'), type: 'image/jpeg' }, background ? AI_MODEL_PRIORITY.background : AI_MODEL_PRIORITY.interactive, trace, signal, onProgress, true) : null;
      if (recognized) {
        text = recognized.text;
        sentences = recognized.sentences;
        source = text ? 'vision' : 'blank';
      }
      // Without a vision server a garbled layer is still returned as the layer's text.
      else if (!hasLayerText || requireReliableText) { text = ''; source = 'none'; }
    }
    const record = { text, source, pageIndex, pageCount: result.pageCount };
    return { result: pageResult(record, stamp, false, started), sentences };
  }

  async function writeCachedPage(document: OcrDocument, record: CachedPageOcrRecord, cleanup: boolean, expected: CachedPageOcrRecord | null) {
    const { text, source, pageIndex, pageCount, edited, speech, summary } = record;
    if (catalog) {
      await catalog.write(document, document.stamp, pageIndex, { text, source, pageIndex, pageCount, edited, speech, summary }, false, stored(expected));
      return;
    }
    const cachePath = cachedPagePath(document, pageIndex);
    await fs.mkdir(options.cacheRoot, { recursive: true });
    if (cleanup) await clearOldPageCaches(document);
    const temporary = `${cachePath}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify({ text, source, pageIndex, pageCount, edited, summary, metadataStamp: document.stamp,
        ...(speech && { speech: { version: SPEECH_SCRIPT_VERSION, ...speech } }),
      }), 'utf8');
      await fs.rename(temporary, cachePath);
      recordCacheName(path.basename(cachePath), true);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }

  async function cachePage(document: OcrDocument, result: PageOcrResult, cleanup: boolean, expected: CachedPageOcrRecord | null, sentences?: string[]) {
    // Configuring a vision model takes effect on the next request when OCR was unavailable.
    if (result.cached || result.source === 'none') return;
    const previous = catalog ? expected : await cachedPage(document, result.pageIndex);
    const retained = result.source !== 'blank' && previous?.text === result.text ? previous.speech : undefined;
    const speech = retained ?? (sentences && result.source === 'vision' ? { sentences, scriptRevision: randomUUID() } : undefined);
    // Keep authored summaries across OCR corrections. Their context revision marks them stale.
    await writeCachedPage(document, { ...result, speech, summary: previous?.summary }, cleanup, expected);
    if (!retained) await removeSpeechAudio(speechLineIds(previous?.speech));
  }

  async function removeSpeechAudio(ids: string[]) {
    if (!ids.length) return;
    await options.speechAudio?.remove(ids).catch(() => log('Could not remove obsolete speech audio.'));
  }

  const queryIndexedPages = pageSearchIndex?.listPages?.bind(pageSearchIndex);
  // Commit cache and index updates in order. OCR can run outside this queue.
  let pageWrites: Promise<unknown> = Promise.resolve();
  function persistPage<T>(operation: () => Promise<T>): Promise<T> {
    const pending = pageWrites.then(operation);
    pageWrites = pending.catch(() => undefined);
    return pending;
  }

  // Keep the completed worker result while the volume recovers. Never wait
  // inside the shared write queue or replay a write that has already started.
  async function persistScanResult(document: OcrDocument, signal: AbortSignal, trace: OcrScanTrace,
    operation: () => Promise<void>) {
    for (let retry = 0; ; retry++) {
      const offline = await persistPage(async () => {
        signal.throwIfAborted();
        trace('verify-source', { retry });
        try {
          await assertCurrent(document);
        } catch (error) {
          if (!(error instanceof LibraryOfflineError) || retry >= SCAN_SOURCE_RETRIES) throw error;
          return error;
        }
        signal.throwIfAborted();
        await operation();
      });
      if (!offline) return;
      await waitForSource(signal, trace, retry, offline);
    }
  }

  async function waitForSource(signal: AbortSignal, trace: OcrScanTrace, retry: number, offline: LibraryOfflineError) {
    trace('verify-source-wait', { retry: retry + 1, retryDelayMs: LIBRARY_VOLUME_COOLDOWN_MS,
      errorCode: offline.code, volumeFailure: offline.volumeFailure });
    try {
      await timers.setTimeout(LIBRARY_VOLUME_COOLDOWN_MS, undefined, { signal });
    } catch (error) {
      // The dispatcher recognizes cancellation by the original reason.
      signal.throwIfAborted();
      throw error;
    }
  }

  async function preferEditedPage(document: OcrDocument, result: PageOcrResult) {
    const latest = catalog ? await savedPage(document, result.pageIndex) : await cachedPage(document, result.pageIndex);
    if (!latest && result.cached) throw Object.assign(new Error('The saved page text has changed.'), { status: 409 });
    return latest && (latest.edited || result.cached)
      ? { ...pageResult(latest, document.stamp, true, Date.now()), durationMs: result.durationMs } : result;
  }
  async function listBlankPages(document: OcrDocument, pages: number[], mode?: 'display') {
    if (catalog) return catalog.blankPages(document);
    const indexed = new Set(pages);
    const candidates = (await listCachedPageIndices(document, mode)).filter((page) => !indexed.has(page));
    const blankPages: number[] = [];
    // Blank results are kept in the OCR cache without a search index row.
    for (let i = 0; i < candidates.length; i += 32) {
      const records = await Promise.all(candidates.slice(i, i + 32).map((page) => cachedPage(document, page)));
      for (const record of records) {
        if (record?.source === 'blank') blankPages.push(record.pageIndex);
      }
    }
    return blankPages.sort((a, b) => a - b);
  }

  const dispatcher = pageSearchIndex && queryIndexedPages ? createOcrScan({
    memoryCache: options.memoryCache,
    resolveDocument,
    assertCurrent,
    async prepare(document, signal, trace) {
      const { folder, filename, sourcePath, cacheStamp } = document;
      const count = await catalog?.pageCount(document);
      if (count) return count;
      const key = `count:${thumbnailIdentityHash(folder, filename)}:${cacheStamp}`;
      const result = await runPageText(key, { sourcePath, pageIndex: null, folder, filename }, DEFAULT_TASK_PRIORITY);
      await persistScanResult(document, signal, trace, () => clearOldPageCaches(document));
      await catalog?.saveCount(document, document.stamp, result.pageCount);
      return result.pageCount;
    },
    listBlankPages,
    listIndexedPages: ({ folder, filename, stamp }, pageIndex) => queryIndexedPages(folder, filename, stamp, pageIndex),
    async recognizePage(document, pageIndex, trace, signal, automatic) {
      const { result, sentences } = await readPage(document, pageIndex, true, trace, signal, undefined, false, automatic);
      trace('persist-queued', { source: result.source, cached: result.cached });
      await persistScanResult(document, signal, trace, async () => {
        trace('check-edits');
        const current = await preferEditedPage(document, result);
        if (current.source === 'none') throw new OcrScanError('unavailable', 'No vision model could read the page.');
        signal.throwIfAborted();
        trace('cache-write');
        await cachePage(document, current, false, null, sentences);
        let indexed = false;
        try {
          if (current.source === 'blank' || (!current.edited && !current.text.trim())) return;
          const { folder, filename, stamp } = document;
          trace('index-write');
          if (!catalog) await pageSearchIndex.save(folder, filename, stamp, pageIndex, current.text);
          trace('index-confirm');
          indexed = (await queryIndexedPages(folder, filename, stamp, pageIndex)).length > 0;
          if (!indexed) throw new Error('Page OCR text was not saved.');
        } finally {
          // The page text is readable from disk even when indexing must retry.
          if (indexed || !current.cached) pageChanged(document, current, true);
        }
      });
    },
    concurrency: async () => visionOcrConcurrency(await resolveVision()),
    log,
  }) : undefined;

  const scan = dispatcher && catalog?.scans ? coordinateScans(dispatcher, catalog.scans, log) : dispatcher;
  const registrations = scan && options.registrationScans
    ? createRegistrationScans(options.registrationScans, scan, log) : undefined;

  async function readPageCount(document: OcrDocument): Promise<number> {
    const count = await catalog?.pageCount(document);
    if (count) return count;
    const { folder, filename, cacheStamp, sourcePath } = document;
    const result = await runPageText(JSON.stringify(['pdf-count', folder, filename, cacheStamp]), {
      sourcePath, folder, filename, pageIndex: null,
    }, INTERACTIVE_PRIORITY);
    await assertCurrent(document);
    await catalog?.saveCount(document, document.stamp, result.pageCount);
    return result.pageCount;
  }

  async function readSummarySource({ folder, filename, pageIndex }: SummaryPage) {
    const document = await resolveDocument(folder, filename);
    const count = await readPageCount(document);
    if (pageIndex >= count) throw changedSource();
    const pages: SummarySource['pages'] = [];
    const missing: number[] = [];
    const revisions = [];
    let current: CachedPageOcrRecord | null = null;
    for (let index = Math.max(0, pageIndex - 1); index <= Math.min(count - 1, pageIndex + 1); index++) {
      const record = await savedPage(document, index, false);
      if (index === pageIndex) current = record;
      const revision = record && pageRevision(record, document.stamp);
      revisions.push(revision);
      // A confirmed blank supplies an empty boundary. The target itself needs prose.
      if (!revision || (!record?.text.trim() && (index === pageIndex || record?.source !== 'blank'))) missing.push(index + 1);
      pages.push({ page: index + 1, position: index === pageIndex ? 'current' : index < pageIndex ? 'previous' : 'next',
        text: record?.text ?? '' });
    }
    await assertCurrent(document);
    const context = createHash('sha256').update(JSON.stringify([pageIndex, revisions])).digest('hex');
    const source: SummarySource = { pages, missing, context, summary: parseSummary(current?.summary) };
    return { source, current, document };
  }

  return {
    withPageEdit: persistPage,
    async summarySource(page) {
      return (await readSummarySource(page)).source;
    },
    async saveSummary(page, context, expected, sentences, signal) {
      return persistPage(async () => {
        const { source, current, document } = await readSummarySource(page);
        if (!current || source.missing.length || context !== source.context ||
          (source.summary?.scriptRevision ?? null) !== expected) throw changedSource();
        const old = source.summary;
        const lineIds = sentences.map((text, i) => old?.sentences[i] === text ? old.lineIds[i] : randomUUID());
        const summary = { context, sentences, lineIds, scriptRevision: randomUUID() };
        signal.throwIfAborted();
        await writeCachedPage(document, { ...current, summary }, false, current);
        if (old) await removeSpeechAudio(old.lineIds.filter((id, index) => lineIds[index] !== id));
        return summary;
      });
    },
    async remapPageEdit(book, previous, current, change) {
      if (catalog) return; // The edit transaction remaps the records alongside the search index.
      const from = { ...book, sourcePath: '', cacheStamp: previous.cacheStamp, stamp: thumbnailSourceStamp(Date.parse(previous.modifiedAt), previous.size) };
      const to = { ...book, sourcePath: '', cacheStamp: current.cacheStamp, stamp: thumbnailSourceStamp(Date.parse(current.modifiedAt), current.size) };
      if (from.cacheStamp === to.cacheStamp) throw new Error('Could not distinguish OCR cache generations.');
      for (const pageIndex of await listCachedPageIndices(from)) {
        const page = pageIndex + 1;
        const target = mapEditedPage(page, change);
        if (target === null || target > change.pageCount || (change.operation === 'replace' && page === change.page)) continue;
        const record = await cachedPage(from, pageIndex);
        if (record) await writeCachedPage(to, { ...record, pageIndex: target - 1, pageCount: change.pageCount }, false, null);
      }
    },
    async publishPageEdit(book, current) {
      await clearOldPageCaches({ ...book, sourcePath: '', cacheStamp: current.cacheStamp, stamp: '' });
    },
    definition,
    scan,
    hasVisionServer: async () => !!await resolveVision(),
    registrations,
    async listScanPages(folder, filename, mode) {
      const document = await resolveDocument(folder, filename);
      const pages = await queryIndexedPages?.(folder, filename, document.stamp) ?? [];
      if (catalog) {
        const result: OcrScanPages = { pages, blankPages: await catalog.blankPages(document) };
        if (mode === 'display' && options.resolveSpeech) {
          const endpoint = await options.resolveSpeech().catch(() => null);
          const profile = endpoint && speechAudioProfile(endpoint);
          const speech = await catalog.speechPages(document, profile ? options.speechAudio?.storageProfile?.(profile) ?? profile : null);
          if (speech.length) result.speechPages = speech;
        }
        return result;
      }
      return { pages, blankPages: await listBlankPages(document, pages, mode) };
    },
    bookmarkModelPhase: (id) => bookmarkModelPhases.get(id) ?? undefined,
    async enqueueBookmark(bookmark) {
      if (!options.bookmarks) return false;
      const payload = await bookmarkPayload(bookmark);
      if (!payload) return false;
      if (!await saveBookmarkOcr(options.bookmarks, bookmark, { status: 'pending', text: null, source: null, error: null })) return false;
      const pending = await options.bookmarks.getBookmark(bookmark.id);
      if (pending?.imageUrl !== bookmark.imageUrl || pending.ocr?.status !== 'pending') return false;
      payload.bookmarkAttempt = pending.ocr.updatedAt;
      if (bookmarkModelPhases.has(bookmark.id)) return true;
      const outcome = options.submit({ key: `bookmark:${bookmark.id}`, payload });
      // 'full' leaves it pending: the next periodic plan picks it up.
      return outcome !== 'unknown-type';
    },
    async getCachedPage(folder, filename, pageIndex) {
      const started = Date.now();
      const document = await resolveDocument(folder, filename, undefined, true);
      const cached = await savedPage(document, pageIndex);
      return cached && pageResult(cached, document.stamp, true, started);
    },
    async getCachedPages(folder, filename, pageIndices, expectedSourceRevision) {
      if (pageIndices.length > 32 || pageIndices.some(index => !Number.isSafeInteger(index) || index < 0)) {
        throw new RangeError('A cached OCR read accepts up to 32 zero-based page indices.');
      }
      const document = await resolveDocument(folder, filename, undefined, true);
      const sourceRevision = createHash('sha256').update(JSON.stringify([document.sourcePath, document.stamp, document.cacheStamp])).digest('hex');
      if (expectedSourceRevision !== undefined && sourceRevision !== expectedSourceRevision) throw changedSource();
      const pages: Array<PageOcrResult | null> = [];
      for (const pageIndex of pageIndices) {
        const started = Date.now();
        // Use the same cache and index fallback, then verify once after all reads.
        const cached = await savedPage(document, pageIndex, false);
        pages.push(cached && pageResult(cached, document.stamp, true, started));
      }
      await assertCurrent(document);
      return { sourceRevision, pages };
    },
    async loadPageTextLayer(folder, filename, pageIndex, lockSource) {
      const started = Date.now();
      const resolve = () => resolveDocument(folder, filename, undefined, true);
      const document = await (lockSource ? lockSource(resolve) : resolve());
      const saved = await savedPage(document, pageIndex);
      if (saved) return pageResult(saved, document.stamp, true, started);

      const { sourcePath, cacheStamp, stamp } = document;
      const key = JSON.stringify(['page-text-layer', folder, filename, cacheStamp, stamp, pageIndex]);
      const extracted = await runPageText(key, { sourcePath, folder, filename, pageIndex }, INTERACTIVE_PRIORITY);
      if (!('text' in extracted)) throw new Error('Missing PDF page text.');

      return persistPage(async () => {
        await assertCurrent(document);
        const latest = await savedPage(document, pageIndex);
        if (latest) return pageResult(latest, stamp, true, started);
        if (extracted.untrusted || meaningfulLength(extracted.text) === 0) return null;

        const result = pageResult({ text: extracted.text, source: 'text-layer', pageIndex, pageCount: extracted.pageCount }, stamp, false, started);
        await cachePage(document, result, false, null);
        await indexPage(folder, filename, stamp, result);
        pageChanged(document, result);
        return { ...result, durationMs: Date.now() - started };
      });
    },
    async getPageSpeechScript(folder, filename, pageIndex, revision) {
      const document = await resolveDocument(folder, filename);
      const record = await savedPage(document, pageIndex);
      if (!record || pageRevision(record, document.stamp) !== revision) return null;
      const speech = record.speech ?? { sentences: null, scriptRevision: null };
      return speech.sentences ? { ...speech, lineIds: speechLineIds(speech) } : speech;
    },
    async savePageSpeechScript(folder, filename, pageIndex, revision, expected, sentences, lines) {
      return persistPage(async () => {
        const document = await resolveDocument(folder, filename);
        const record = await savedPage(document, pageIndex);
        if (!record || pageRevision(record, document.stamp) !== revision) return null;
        if ((record.speech?.scriptRevision ?? null) !== expected) return null;
        await assertCurrent(document);
        const previousIds = speechLineIds(record.speech);
        const previous = new Map(previousIds.map((id, index) => [id, record.speech?.sentences?.[index]]));
        if (lines?.some(({ id }) => id && !previous.has(id))) return null;
        const lineIds = sentences?.map((text, index) => {
          const id = lines?.[index]?.id;
          return id && previous.get(id) === text ? id : randomUUID();
        });
        const speech = { sentences, scriptRevision: randomUUID(), ...(lineIds && { lineIds }) };
        await writeCachedPage(document, { ...record, speech }, false, record);
        const retained = new Set(lineIds);
        await removeSpeechAudio(previousIds.filter((id) => !retained.has(id)));
        return speech;
      });
    },
    async inspectPdf(folder, filename) {
      const document = await resolveDocument(folder, filename);
      const result = await runPageText(JSON.stringify(['pdf-info', folder, filename, document.cacheStamp]), {
        sourcePath: document.sourcePath, folder, filename, pageIndex: null, inspectDocument: true,
      }, INTERACTIVE_PRIORITY);
      await assertCurrent(document);
      if (!('firstPage' in result)) throw new Error('Missing PDF inspection result.');
      return result;
    },
    async readPdfOutline(folder, filename, rows) {
      const document = await resolveDocument(folder, filename);
      const input = rows ? { rows } : { filename };
      const key = rows ? createHash('sha256').update(JSON.stringify(rows)).digest('hex') : null;
      const result = await runPageText(JSON.stringify(['pdf-outline', folder, filename, document.cacheStamp, key]), {
        sourcePath: document.sourcePath, folder, filename, pageIndex: null, outline: input,
      }, INTERACTIVE_PRIORITY);
      await assertCurrent(document);
      if (!('outline' in result) || !result.outline) throw new Error('Missing PDF outline result.');
      return result.outline;
    },
    async renderPageImage(folder, filename, pageIndex, maxEdge = 2560) {
      const document = await resolveDocument(folder, filename);
      const result = await runPageText(JSON.stringify(['bot-image', folder, filename, document.cacheStamp, pageIndex, maxEdge]), {
        sourcePath: document.sourcePath, folder, filename, pageIndex, render: { width: maxEdge, quality: 90, fullPageImage: true },
      }, INTERACTIVE_PRIORITY);
      await assertCurrent(document);
      if (!('image' in result) || !result.image) throw new Error('Missing PDF page image');
      return { ...result.image, pageWidth: result.pageWidth, pageHeight: result.pageHeight };
    },
    async readReferencePage(folder, filename, pageIndex, signal, cachedOnly) {
      signal?.throwIfAborted();
      const document = await resolveDocument(folder, filename);
      const saved = await savedPage(document, pageIndex);
      if (saved?.source === 'blank') return '';
      const text = saved?.text.trim();
      if (saved && text && (saved.edited || saved.source !== 'ocr-search-index' || !isUntrustedTextLayer('hidden', text))) return text;
      if (cachedOnly) return null;
      const { result } = await readPage(document, pageIndex, false, undefined, signal, undefined, true, true);
      await assertCurrent(document);
      return result.source === 'blank' ? '' : result.text.trim() || null;
    },
    async readPdfPageText(folder, filename, pageIndex, region) {
      const document = await resolveDocument(folder, filename);
      const result = await runPageText(JSON.stringify(['pdf-text', folder, filename, document.cacheStamp, pageIndex, region]), {
        sourcePath: document.sourcePath, folder, filename, pageIndex, normalizedRect: region,
      }, INTERACTIVE_PRIORITY);
      await assertCurrent(document);
      if (!('text' in result)) throw new Error('Missing PDF page text');
      return result;
    },
    async pdfPageCount(folder, filename, reportVolumeFailure) {
      return readPageCount(await resolveDocument(folder, filename, undefined, reportVolumeFailure));
    },
    async savePageText(folder, filename, pageIndex, revision, text) {
      const started = Date.now();
      return persistPage(async () => {
        const document = await resolveDocument(folder, filename);
        const cached = await savedPage(document, pageIndex);
        if (!cached || (pageRevision(cached, document.stamp) !== revision && !(cached.edited && cached.source !== 'blank' && cached.text === text))) {
          throw Object.assign(new Error('The saved page text has changed.'), { status: 409 });
        }
        const source = cached.source === 'blank' ? 'ocr-search-index' : cached.source;
        const result = pageResult({ ...cached, source, text, edited: true }, document.stamp, false, started);
        await assertCurrent(document);
        await cachePage(document, result, false, cached);
        try {
          if (!catalog) await pageSearchIndex?.save(folder, filename, document.stamp, pageIndex, text);
        } catch (error) {
          restoringPageIndex = undefined;
          throw error;
        } finally {
          pageChanged(document, result);
        }
        return { ...result, cached: true, durationMs: Date.now() - started };
      });
    },
    async markPageBlank(folder, filename, pageIndex, revision) {
      const started = Date.now();
      return persistPage(async () => {
        const document = await resolveDocument(folder, filename);
        const cached = await savedPage(document, pageIndex);
        const alreadyMarked = cached?.source === 'blank' && cached.edited;
        if (!alreadyMarked && (cached ? pageRevision(cached, document.stamp) : null) !== revision) {
          throw Object.assign(new Error('The saved page text has changed.'), { status: 409 });
        }
        const pageCount = cached?.pageCount ?? await readPageCount(document);
        if (pageIndex >= pageCount) {
          throw Object.assign(new Error('The page is outside the PDF.'), { status: 400 });
        }
        const record = { text: '', source: 'blank', edited: true, pageIndex, pageCount } as const;
        const result = pageResult(record, document.stamp, false, started);
        await assertCurrent(document);
        await cachePage(document, result, false, cached);
        try {
          if (!catalog) await pageSearchIndex?.removePage?.(folder, filename, document.stamp, pageIndex);
        } catch (error) {
          restoringPageIndex = undefined;
          throw error;
        } finally {
          if (!alreadyMarked) pageChanged(document, result);
        }
        return { ...result, cached: true, durationMs: Date.now() - started };
      });
    },
    async deletePageText(folder, filename, pageIndex, revision) {
      await persistPage(async () => {
        const document = await resolveDocument(folder, filename);
        const cached = await savedPage(document, pageIndex);
        if (!cached) return;
        if (pageRevision(cached, document.stamp) !== revision) {
          throw Object.assign(new Error('The saved page text has changed.'), { status: 409 });
        }
        await assertCurrent(document);
        if (catalog) await catalog.write(document, document.stamp, pageIndex, null, false, stored(cached));
        else {
          await pageSearchIndex?.removePage?.(folder, filename, document.stamp, pageIndex);
          const cachedFile = cachedPagePath(document, pageIndex);
          await fs.rm(cachedFile, { force: true });
          recordCacheName(path.basename(cachedFile), false);
        }
        await removeSpeechAudio([...speechLineIds(cached.speech), ...(cached.summary?.lineIds ?? [])]);
        options.onPageChanged?.({ folder, filename, pageIndex, revision: null, scan: false });
      });
    },
    async recognizePage(folder, filename, pageIndex, onProgress, lockSource, rescan = false, signal) {
      const started = Date.now();
      const resolve = () => resolveDocument(folder, filename, undefined, true);
      const document = await (lockSource ? lockSource(resolve) : resolve());
      const before = rescan ? await cachedPage(document, pageIndex) : null;
      if (rescan === 'empty') {
        const saved = before ?? await savedPage(document, pageIndex);
        if (saved && (saved.text.trim() || saved.source === 'blank')) return pageResult(saved, document.stamp, true, started);
      }
      const reread = rescan === true || (rescan === 'empty' && before !== null);
      const { result, sentences } = await readPage(document, pageIndex, false, undefined, signal, onProgress, reread);
      return persistPage(async () => {
        signal?.throwIfAborted();
        await assertCurrent(document);
        if (reread) {
          const latest = await cachedPage(document, pageIndex);
          if (latest?.edited && (!before || pageRevision(before, document.stamp) !== pageRevision(latest, document.stamp))) {
            throw Object.assign(new Error('Page text changed during OCR'), { status: 409 });
          }
        }
        const current = reread ? result : await preferEditedPage(document, result);
        signal?.throwIfAborted();
        await cachePage(document, current, true, before, sentences);
        try {
          if (!catalog && reread && current.source === 'blank') {
            await pageSearchIndex?.removePage?.(folder, filename, document.stamp, pageIndex);
          } else if (!catalog && reread && pageSearchIndex && current.source !== 'none') {
            await pageSearchIndex.save(folder, filename, document.stamp, pageIndex, current.text);
          } else await indexPage(folder, filename, document.stamp, current);
        } finally {
          if (!current.cached) pageChanged(document, current);
        }
        return { ...current, durationMs: Date.now() - started };
      });
    },
  };
}
