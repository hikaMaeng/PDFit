import { parseTranslationBook } from '../../common/protocol/page-translation/index.js';
import { comicSection, COMIC_PRODUCTION_STAGES, COMIC_LLM_STAGES, STUDY_ID,
  type ComicBook, type ComicJob } from '../../common/protocol/study-comic/index.js';
import { isStudyBatchSupplement, type StudyBatchSectionPriority } from '../../common/protocol/study-comic/batch.js';
import { EDUCATION_LANGUAGES } from '../../common/protocol/study-comic/education.js';
import type { MetadataStore } from '../../shared/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import { comicAiClient, ComicAiHttpFailure, type ComicAiJob } from './comicAiClient.js';
import { createComicAiJobs, projectComicAiJob } from './comicAiJobs.js';
import type { ComicAiLink } from './comicAiLinks.js';
import { sharedPartParents } from './outlineLinks.js';
import type { StudyComicOptions } from './router.js';
import { ComicFailure, ComicSourceOcrFailure, comicErrorCode, comicJobActive, type createComicSource } from './source.js';

type Book = Omit<ComicBook, 'key'>;
type Input = { setId: string; language: string; jobId?: string; retry?: boolean; refreshSource?: boolean; title?: string };
type Result = { state: 'waiting' | 'done' | 'failed'; jobId?: string; detail?: string };

const languages = new Set<string>(EDUCATION_LANGUAGES);
const stages = new Set<string>([...COMIC_LLM_STAGES, ...COMIC_PRODUCTION_STAGES, 'lettering']);
const validKey = (key: string) => typeof key === 'string' && key.length <= 240 && /^\d+(?:\.\d+)*$/.test(key);
const rejectedByComicAi = (error: unknown): error is ComicAiHttpFailure =>
  error instanceof ComicAiHttpFailure && [400, 401, 403, 404, 405, 410, 413, 415, 422].includes(error.status);
const waiting = (jobId?: string, detail?: string): Result => ({ state: 'waiting', ...(jobId && { jobId }), ...(detail && { detail }) });
const done = (jobId?: string): Result => ({ state: 'done', ...(jobId && { jobId }) });
const failed = (detail: string, jobId?: string): Result => ({ state: 'failed', ...(jobId && { jobId }), detail });
const importedRevisionMatches = (link: ComicAiLink | null, imageRevision: string | null | undefined) =>
  link?.imported === true && Boolean(link.publishedRevision) && link.publishedRevision === imageRevision;

const stageDetail = (raw: ComicAiJob, job: ComicJob) => raw.stage && stages.has(raw.stage) ? raw.stage : job.phase;
function failureDetail(raw: ComicAiJob, job: ComicJob) {
  const message = typeof raw.error?.message === 'string' ? raw.error.message : '';
  // Remote errors can contain provider URLs and credentials. Expose known categories only.
  if ((raw.error?.code === 'script' || job.error === 'script') && /lesson review rejected/i.test(message)) {
    return [stageDetail(raw, job), 'script', 'lessonRejected'].join(':');
  }
  const reason = /timed out|timeout/i.test(message) ? 'timeout'
    : /model_loading|model is still loading/i.test(message) ? 'modelLoading'
    : /connection or response read failed/i.test(message) ? 'transport'
    : /did not pass review/i.test(message) ? 'reviewRejected' : null;
  return [stageDetail(raw, job), job.error ?? 'failed', reason].filter(Boolean).join(':');
}

export function createBatchComics(options: StudyComicOptions, source: ReturnType<typeof createComicSource>,
  ocr: OcrService, metadata: MetadataStore, viewer?: AbortSignal) {
  const { store, education } = options;
  const comicai = createComicAiJobs(store, education, options.comicAiToken, options.request,
    options.resolveComicAiText, options.hasDefaultImage, { followManualBatchRetry: false, viewer });
  const checking = new Set<string>();

  async function plan(book: Book) {
    const parsed = parseTranslationBook(book);
    if (!parsed) throw new ComicFailure('outline');
    const entries = await metadata.getBookOutline?.(parsed.folder, parsed.filename);
    if (!entries?.length) return [];
    const count = await ocr.pdfPageCount(parsed.folder, parsed.filename);
    if (!Number.isSafeInteger(count) || count < 1) throw new ComicFailure('outline');
    const frequencies = new Map<string, number>();
    for (const { key } of entries) frequencies.set(key, (frequencies.get(key) ?? 0) + 1);
    const eligible = entries.map(({ key }, index) =>
      validKey(key) && frequencies.get(key) === 1 && comicSection(entries, index, count) !== null);
    // Group labels link to their first Part for navigation. Only an unchanged
    // automatic outline can omit them from the production queue.
    const parents = sharedPartParents(entries);
    if (parents.length && eligible.every(Boolean) && (await store.batchPool.query(`
      SELECT 1 FROM book_outlines WHERE folder=$1 AND filename=$2
        AND is_manually_edited IS FALSE AND entries=$3::jsonb`,
      [parsed.folder, parsed.filename, JSON.stringify(entries)])).rowCount === 1) {
      for (const index of parents) eligible[index] = false;
    }
    const supplemental = entries.map(({ title }) => isStudyBatchSupplement(title));
    return entries.flatMap(({ key, title, depth }, index) => {
      if (!eligible[index]) return [];
      let priority: StudyBatchSectionPriority = 'body';
      if (supplemental[index]) priority = 'supplement';
      else for (let child = index + 1; child < entries.length && entries[child].depth > depth; child++) {
        if (eligible[child] && !supplemental[child]) {
          priority = 'overview';
          break;
        }
      }
      return [{ key, title, priority }];
    });
  }

  async function recoverSource(book: ComicBook, error: ComicSourceOcrFailure) {
    const [page] = error.missingPages;
    if (page === undefined || !Number.isSafeInteger(page) || page < 1) return failed('ocr');
    const pageIndex = page - 1;
    const saved = await ocr.getCachedPage(book.folder, book.filename, pageIndex);
    // A nonempty OCR result that source validation rejected needs a person to check it.
    if (saved && (saved.edited || saved.text.trim() || saved.source === 'blank')) return failed(`ocr:${page}`);
    try {
      const result = await ocr.recognizePage(book.folder, book.filename, pageIndex, undefined, undefined, 'empty');
      return result.pageIndex === pageIndex && (result.source === 'blank' || result.text.trim())
        ? waiting(undefined, `ocr:${page}`) : failed(`ocr:${page}`);
    } catch (cause) {
      return failed((cause as { status?: number } | null)?.status === 409 ? 'changed' : `ocr:${page}`);
    }
  }

  async function follow(book: ComicBook, link: ComicAiLink, input: Input, hasDraft: boolean): Promise<Result> {
    try {
      const url = await comicai.requireUrl();
      if (url !== link.url) return failed('changed', link.id);
      const raw = await comicAiClient(url, options.comicAiToken, options.request).job(link.id);
      const job = projectComicAiJob(link, raw);
      // Legacy episodes share several stage names but open a different manual editor.
      if (comicJobActive(job)) return waiting(link.id, link.kind === 'production' ? stageDetail(raw, job) : job.phase);
      if (job.phase === 'done') {
        // The normal importer owns page validation, cut ordering and the publication transaction.
        const imported = await comicai.latest(book);
        const [latest, stored] = await Promise.all([store.comicAiLinks.latest(book), store.get(book)]);
        if (latest && stored?.published && importedRevisionMatches(latest, stored.imageRevision) && imported?.id === latest.id) {
          return done(latest.id);
        }
        if (latest?.id !== link.id) return waiting(link.id, 'busy');
        return imported?.error === 'comicaiConnection'
          ? waiting(link.id, 'comicaiConnection') : failed(imported?.error ?? 'publication', link.id);
      }
      if (job.phase === 'cancelled') return failed('cancelled', link.id);
      if (hasDraft) return failed('manualDraft', link.id);
      if (input.jobId && link.id !== input.jobId) return failed('changed', link.id);
      if (input.retry && job.resumable && link.kind === 'production') {
        const resumed = await comicai.retry(link, url);
        return waiting(resumed.id);
      }
      return failed(failureDetail(raw, job), link.id);
    } catch (error) {
      if (rejectedByComicAi(error)) return failed(`comicai:${error.status}`, link.id);
      const code = comicErrorCode(error);
      return code === 'busy' || code === 'comicaiConnection' ? waiting(link.id, code) : failed(code, link.id);
    }
  }

  async function runSection(book: ComicBook, input: Input): Promise<Result> {
    const stored = await store.get(book);
    const link = await store.comicAiLinks.latest(book);
    if (input.refreshSource) {
      if (!input.retry || !input.jobId || !input.title || !link || stored) return failed('changed', input.jobId);
    } else {
      if (stored?.published) {
        if (link && importedRevisionMatches(link, stored.imageRevision)) return done(link.id);
        if (!input.jobId || input.jobId !== link?.id || link.imported) return done(input.jobId);
      }
      if (link) return follow(book, link, input, stored !== null && !stored.published);
      if (stored) return failed('manualDraft', input.jobId);
      const legacy = await store.jobs.latest(book);
      if (legacy) return comicJobActive(legacy) ? waiting(legacy.id, legacy.phase) : failed(legacy.error ?? 'changed', legacy.id);
      if (input.jobId) return failed('changed', input.jobId);
    }

    const entries = await metadata.getBookOutline?.(book.folder, book.filename);
    if (entries?.filter(entry => entry.key === book.key).length !== 1) return failed('outline');
    const url = await comicai.requireUrl();
    const library = await education.library.snapshot(input.setId);
    if (!library?.episodes.length) return failed('educationSet');
    try {
      const snapshot = await source.snapshot(book);
      const context = await source.context(book, snapshot.pages);
      if (input.refreshSource && input.jobId) {
        if (snapshot.section.title !== input.title) return failed('changed', input.jobId);
        const parentId = input.jobId;
        const admitted = await source.commit(book, snapshot, () => comicai.submitProduction(book, url, snapshot.section,
          input.language, null, snapshot.hash, library, context, undefined, undefined, {
            parentId, accepts: (raw, job) => failureDetail(raw, job) === 'scenario:script',
          }));
        return waiting(admitted.id, 'objectives');
      }
      const newlyLinked = await store.comicAiLinks.latest(book);
      if (newlyLinked) return follow(book, newlyLinked, { ...input, retry: false }, false);
      const admitted = await comicai.submitProduction(book, url, snapshot.section, input.language,
        null, snapshot.hash, library, context);
      return waiting(admitted.id, 'objectives');
    } catch (error) {
      if (error instanceof ComicSourceOcrFailure && !input.refreshSource) return recoverSource(book, error);
      throw error;
    }
  }

  return {
    plan,
    async run(book: ComicBook, input: Input): Promise<Result> {
      const parsed = parseTranslationBook(book);
      if (!parsed || !validKey(book.key)) return failed('outline', input.jobId);
      if (!STUDY_ID.test(input.setId)) return failed('educationSet', input.jobId);
      if (!languages.has(input.language) || (input.jobId !== undefined && !STUDY_ID.test(input.jobId))) return failed('invalid', input.jobId);
      const key = JSON.stringify([parsed.folder, parsed.filename, book.key]);
      if (checking.has(key)) return waiting(input.jobId, input.refreshSource ? 'busy' : undefined);
      checking.add(key);
      try {
        return await runSection({ ...parsed, key: book.key }, input);
      } catch (error) {
        if (rejectedByComicAi(error)) return failed(`comicai:${error.status}`, input.jobId);
        const code = comicErrorCode(error);
        if (code === 'busy' || code === 'comicaiConnection') return waiting(input.jobId, code);
        return failed(code, input.jobId);
      } finally {
        checking.delete(key);
      }
    },
  };
}
