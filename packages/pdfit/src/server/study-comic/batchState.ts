import { randomUUID } from 'node:crypto';
import { EDUCATION_LANGUAGES } from '../../common/protocol/study-comic/education.js';
import { COMIC_LLM_STAGES, COMIC_PRODUCTION_STAGES,
  type ComicAiSet, type ComicBook, type StudyBatch, type StudyBatchBook, type StudyBatchSection } from '../../common/protocol/study-comic/index.js';
import type { StudyBatchRetryStage } from '../../common/protocol/study-comic/batch.js';
import type { MetadataStore } from '../../shared/index.js';
import type { createBatchPrepare } from './batchPrepare.js';
import type { createBatchComics } from './batchComics.js';
import type { Selection } from './batch.worker.js';

export class BatchConflict extends Error {}

const bookKey = ({ folder, filename }: Pick<StudyBatchBook, 'folder' | 'filename'>) => JSON.stringify([folder, filename]);

export async function startBatch(input: Record<string, unknown>, sets: ComicAiSet[], metadata: Pick<MetadataStore, 'listBooksByTag'>): Promise<StudyBatch> {
  const { tag, books, setId, language } = input;
  if (typeof tag !== 'string' || !tag.trim() || tag.includes('\0') || !Array.isArray(books) || !books.length ||
    typeof language !== 'string' || !EDUCATION_LANGUAGES.some(item => item === language) ||
    typeof setId !== 'string' || !sets.some(item => item.id === setId && item.episodeCount > 0)) throw new BatchConflict();
  const tagged = await metadata.listBooksByTag(tag);
  const expected = new Set(tagged.map(bookKey));
  if (expected.size !== books.length || tagged.length !== books.length) throw new BatchConflict();
  const snapshot = books.map(book => {
    if (typeof book?.folder !== 'string' || typeof book.filename !== 'string' || book.driveFileId ||
      !expected.delete(bookKey(book))) throw new BatchConflict();
    return { folder: book.folder as string, filename: book.filename as string, stage: 'ocr' as const };
  });
  return { id: randomUUID(), status: 'running', tag, language, setId, updatedAt: Date.now(), books: snapshot };
}

export function controlBatch(batch: StudyBatch, action: unknown) {
  if (action === 'pause' && batch.status === 'running') batch.status = 'paused';
  else if (action === 'resume' && batch.status === 'paused') batch.status = 'running';
  else if (action === 'retry' && batch.status === 'attention') {
    for (const book of batch.books) {
      if (book.stage !== 'failed') continue;
      if (book.failedStage && book.startedAt) book.startedAt = Math.max(Date.now(), book.startedAt + 1);
      book.stage = book.failedStage ?? 'comic';
      delete book.failedStage;
      delete book.attempts;
      delete book.checkAfter;
      delete book.detail;
      for (const section of book.sections ?? []) {
        if (section.state !== 'failed') continue;
        section.state = 'pending';
        section.retry = true;
        section.attempts = 0;
        delete section.retryStages;
        delete section.connectionFailures;
        delete section.checkAfter;
        delete section.finishedAt;
      }
    }
    batch.status = 'running';
  } else throw new BatchConflict();
  delete batch.pauseReason;
  batch.updatedAt = Date.now();
}

export function settleBatch(batch: StudyBatch) {
  if (batch.books.every(book => book.stage === 'done' || book.stage === 'failed')) {
    batch.status = batch.books.some(book => book.stage === 'failed') ? 'attention' : 'done';
  }
}

type Dependencies = {
  prepare: ReturnType<typeof createBatchPrepare>;
  comics: ReturnType<typeof createBatchComics>;
  inspect: (folder: string, filename: string) => Promise<{done: number; total?: number}>;
};
type Picked = NonNullable<Selection>;
const protectedFailure = /cancel|manualDraft|changed|educationSet|educationImage|educationLlm|^config$|^invalid$|^outline$|^publication$|^comicai:4|^ocr:/i;
const recoverableFailure = /:(?:timeout|transport|modelLoading|reviewRejected)$/;
const needsLessonReview = /:script:lessonRejected$/;
const retryStages = [...COMIC_LLM_STAGES, ...COMIC_PRODUCTION_STAGES, 'lettering'] as const;

function failureStage(detail: string | undefined) {
  const prefix = detail?.match(/^([^:]+):/)?.[1];
  return retryStages.find(stage => stage === prefix);
}

function markRetry(section: StudyBatchSection, stage: StudyBatchRetryStage) {
  section.retryStages = [...new Set([...(section.retryStages ?? []), stage])];
  delete section.attempts;
  section.retry = true;
}

function restoreLegacyRetryStage(section: StudyBatchSection) {
  if (!section.attempts || section.retryStages) return;
  const stage = failureStage(section.detail);
  if (!stage) return;
  section.retryStages = [stage];
  delete section.attempts;
}

export function followManualBatchRetry(batch: StudyBatch | null, book: ComicBook, parentId: string, childId: string) {
  if (batch?.status !== 'running' || parentId === childId) return false;
  const entry = batch.books.find(item => item.folder === book.folder && item.filename === book.filename);
  if (!entry || (entry.stage !== 'comic' && (entry.stage !== 'failed' || entry.failedStage))) return false;
  const section = entry.sections?.find(item => item.key === book.key);
  if (section?.state !== 'failed' || section.jobId !== parentId) return false;
  restoreLegacyRetryStage(section);
  section.jobId = childId;
  section.state = 'waiting';
  delete section.retry;
  delete section.detail;
  delete section.connectionFailures;
  delete section.checkAfter;
  delete section.finishedAt;
  entry.stage = 'comic';
  return true;
}

const queuedPreparation = 'retry-preparation';

export function retryBatchPreparation(batch: StudyBatch, input: Record<string, unknown>) {
  const { bookIndex, failedStage, startedAt, detail } = input;
  if (batch.status !== 'running' || typeof bookIndex !== 'number' || !Number.isSafeInteger(bookIndex) || bookIndex < 0 ||
    (failedStage !== 'ocr' && failedStage !== 'outline') ||
    typeof startedAt !== 'number' || !Number.isSafeInteger(startedAt) || startedAt <= 0 || startedAt === Number.MAX_SAFE_INTEGER ||
    typeof detail !== 'string' || !detail.trim() || /cancel|deleted|changed/i.test(detail)) throw new BatchConflict();
  const book = batch.books[bookIndex];
  if (book?.stage !== 'failed' || book.sections?.length || book.failedStage !== failedStage ||
    book.startedAt !== startedAt || book.detail !== detail) throw new BatchConflict();
  book.stage = failedStage;
  delete book.failedStage;
  delete book.attempts;
  delete book.checkAfter;
  book.detail = queuedPreparation;
  // A second failure may have identical text, even in the same millisecond.
  book.startedAt = Math.max(Date.now(), startedAt + 1);
  batch.updatedAt = Date.now();
}

// Filter only the worker's view. Its indices still refer to the saved books.
export function preparationSnapshot(batch: StudyBatch | null) {
  if (batch?.status !== 'running') return batch;
  const preparing = (book: StudyBatchBook) => book.stage === 'ocr' || book.stage === 'outline';
  const first = batch.books.find(book => preparing(book) && book.detail === queuedPreparation);
  if (!first) return batch;
  const active = (book: StudyBatchBook) => preparing(book) && book.startedAt && book.detail !== queuedPreparation;
  const busy = batch.books.some(active);
  return { ...batch, books: batch.books.map(book => {
    if (!preparing(book) || (busy ? active(book) : book === first)) return book;
    return { ...book, stage: 'failed' as const };
  }) };
}

export function retryBatchSection(batch: StudyBatch, input: Record<string, unknown>) {
  const { bookIndex, key, jobId, finishedAt } = input;
  if (batch.status !== 'running' || typeof bookIndex !== 'number' || !Number.isSafeInteger(bookIndex) || bookIndex < 0 ||
    typeof key !== 'string' || typeof jobId !== 'string' || !jobId ||
    typeof finishedAt !== 'number' || !Number.isSafeInteger(finishedAt)) throw new BatchConflict();
  const book = batch.books[bookIndex];
  if (!book || (book.stage !== 'comic' && (book.stage !== 'failed' || book.failedStage))) throw new BatchConflict();
  const section = book.sections?.find(item => item.key === key);
  if (input.refreshSource !== undefined && input.refreshSource !== true) throw new BatchConflict();
  const refresh = input.refreshSource === true;
  if (!section || section.state !== 'failed' || section.jobId !== jobId || section.finishedAt !== finishedAt ||
    !section.detail || protectedFailure.test(section.detail) ||
    (refresh ? section.detail !== 'scenario:script' :
      !recoverableFailure.test(section.detail) && !needsLessonReview.test(section.detail))) throw new BatchConflict();
  markRetry(section, failureStage(section.detail) ?? 'unknown');
  if (refresh) section.refreshSource = true;
  section.state = 'pending';
  delete section.detail;
  delete section.connectionFailures;
  delete section.checkAfter;
  delete section.finishedAt;
  book.stage = 'comic';
  batch.updatedAt = Date.now();
  return { bookIndex, key };
}

function finishSection(book: StudyBatchBook, section: StudyBatchSection, failed: boolean) {
  delete section.refreshSource;
  section.state = failed ? 'failed' : 'done';
  section.finishedAt = Date.now();
  if (book.sections!.every(item => item.state === 'done' || item.state === 'failed')) {
    book.stage = book.sections!.some(item => item.state === 'failed') ? 'failed' : 'done';
  }
}

export function finishPublishedBatchRetry(book: StudyBatchBook, section: StudyBatchSection, jobId: string) {
  section.jobId = jobId;
  section.retry = false;
  delete section.detail;
  delete section.checkAfter;
  delete section.connectionFailures;
  finishSection(book, section, false);
}

export async function advance(batch: StudyBatch, pick: Picked, deps: Dependencies) {
  const book = batch.books[pick.book];
  const { folder, filename } = book;
  if (pick.inspect) {
    book.checked = true;
    // This is opportunistic. If a source is unavailable, the ordinary OCR lane will check it in turn.
    const progress = await deps.inspect(folder, filename).catch(() => null);
    if (progress) {
      book.done = progress.done;
      book.total = progress.total;
      if (progress.total && progress.done === progress.total) {
        book.startedAt = book.scannedAt = Date.now();
        book.stage = 'outline';
      }
    }
    return 1000;
  }
  book.startedAt ??= Date.now();
  if (pick.section !== undefined) {
    const item = book.sections![pick.section];
    if (item.state === 'done' || item.state === 'failed') return 1200;
    if (item.checkAfter && item.checkAfter > Date.now()) return Math.max(100, item.checkAfter - Date.now());
    delete item.checkAfter;
    // Old batches may still hold the failed stage while their retry is waiting to start.
    // Keep the old section-wide limit when that stage can no longer be recovered.
    restoreLegacyRetryStage(item);
    item.startedAt ??= Date.now();
    const result = await deps.comics.run({ folder, filename, key: item.key },
      { language: batch.language, setId: batch.setId, jobId: item.jobId, retry: item.retry,
        ...(item.refreshSource && { refreshSource: true, title: item.title }) });
    // Keep the request tied to its failed parent until the new source has its own job.
    if (item.refreshSource && result.jobId && result.jobId !== item.jobId) {
      delete item.refreshSource;
      item.retry = false;
    }
    item.jobId = result.jobId ?? item.jobId;
    item.detail = result.detail;
    if (result.state === 'waiting') {
      if (result.detail === 'comicaiConnection') {
        item.connectionFailures = (item.connectionFailures ?? 0) + 1;
        if (item.connectionFailures >= 5 && !item.jobId) {
          finishSection(book, item, true);
          return 1200;
        }
        item.checkAfter = Date.now() + 60_000;
      } else {
        delete item.connectionFailures;
        // A manual handoff can leave two linked jobs to observe. Rotate their
        // checks without admitting more sections while a linked job is active.
        if (item.jobId && batch.books.some(entry => entry.stage === 'comic' &&
          entry.sections?.some(other => other !== item && other.state === 'waiting' && other.jobId))) {
          item.checkAfter = Date.now() + 30_000;
        }
      }
      if (!item.refreshSource && result.detail !== 'busy' && result.detail !== 'comicaiConnection') item.retry = false;
      item.state = 'waiting';
      return result.detail === 'comicaiConnection' ? 60_000 : 30_000;
    }
    item.retry = false;
    const stage = failureStage(result.detail) ?? 'unknown';
    if (result.state === 'failed' && !item.refreshSource && !protectedFailure.test(result.detail ?? '') &&
      !needsLessonReview.test(result.detail ?? '') &&
      !item.attempts && !item.retryStages?.includes(stage)) {
      markRetry(item, stage);
      item.state = 'waiting';
      item.checkAfter = Date.now() + 60_000;
      return 60_000;
    }
    finishSection(book, item, result.state === 'failed');
    return 1200;
  }
  const stage = book.stage;
  if (stage !== 'ocr' && stage !== 'outline') throw new BatchConflict();
  if (book.checkAfter && book.checkAfter > Date.now()) return Math.max(100, book.checkAfter - Date.now());
  delete book.checkAfter;
  const result = await deps.prepare({ folder, filename }, stage);
  if (stage === 'ocr') {
    book.done = result.done ?? book.done;
    book.total = result.total ?? book.total;
  }
  book.detail = result.detail;
  if (result.state === 'waiting') {
    // After the one-time survey the shared scheduler owns this delay. Rewriting an unchanged
    // batch every 20 seconds would also rewrite the outline and all recorded job IDs.
    if (!batch.books.some(other => !other.checked && !other.startedAt)) return 20_000;
    book.checkAfter = Date.now() + 20_000;
    return 1000;
  }
  if (result.state === 'done') {
    if (stage === 'ocr') {
      book.stage = 'outline';
      book.scannedAt = Date.now();
    } else {
      const entries = await deps.comics.plan({ folder, filename }).catch(() => null);
      if (!entries) {
        book.detail = 'outline-plan-unavailable';
        if (!book.attempts) {
          book.attempts = 1;
          book.checkAfter = Date.now() + 60_000;
          return 60_000;
        }
        book.stage = 'failed';
        book.failedStage = stage;
        return 1200;
      }
      if (entries.length) {
        book.stage = 'comic';
        book.sections = entries.map(entry => ({ ...entry, state: 'pending' }));
        book.outlinedAt = Date.now();
      } else {
        book.stage = 'failed';
        book.failedStage = stage;
        book.detail = 'outline-no-sections';
      }
    }
    delete book.attempts;
    return 1200;
  }
  if (!book.attempts && !/deleted|cancel|changed|unusable|no-linked|invalid/.test(result.detail ?? '')) {
    book.attempts = 1;
    book.checkAfter = Date.now() + 60_000;
    return 60_000;
  }
  book.stage = 'failed';
  book.failedStage = stage;
  return 1200;
}
