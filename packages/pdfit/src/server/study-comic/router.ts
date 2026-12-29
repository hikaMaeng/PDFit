import { viewerAiSignal } from '../services/viewerAi.js';
import { Router, type RequestHandler } from 'express';
import { parseTranslationBook } from '../../common/protocol/page-translation/index.js';
import { PDF_PAGE_REVISION_HEADER } from '../../common/protocol/pdf-page-edit/index.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { LIBRARY_VOLUME_COOLDOWN_MS, LibraryOfflineError } from '../services/libraryVolume.js';
import { COMIC_LLM_STAGES, COMIC_PRODUCTION_STAGES, parseComicStoryboard, STUDY_ID, type ComicBook,
  type ComicPipeline, type ComicProgress, type ComicRecord, type ComicOutlineStatus, type ComicSaved,
  type ComicStatus, type ComicTaskStage } from '../../common/protocol/study-comic/index.js';
import { localStudyRequest } from './educationRouter.js';
import type { StudyEducationStore } from './educationStore.js';
import { MANUAL_COMIC_SOURCE } from './jobs.js';
import { createManualComicRouter } from './manual.js';
import { displayArtifacts } from './pipeline.js';
import { plotEvidenceMatches } from '../../common/protocol/study-comic/plot.js';
import { ComicFailure, ComicSourceOcrFailure, comicErrorCode, comicJobActive, sameComicSource, type createComicSource } from './source.js';
import type { StudyComicStore } from './store.js';
import { createComicAiJobs, parseComicAiTask, projectComicAiJob, projectComicAiTasks } from './comicAiJobs.js';
import { EDUCATION_LANGUAGES, type ResolveComicAiText, type ComicAiTextSelection } from '../../common/protocol/study-comic/education.js';

export type StudyComicOptions = {
  enableTagBatch?: boolean;
  batchDiskReady?: () => Promise<boolean>;
  onBatchActivity?: (active: boolean) => void;
  store: StudyComicStore;
  education: StudyEducationStore;
  comicAiToken?: string;
  resolveComicAiText?: ResolveComicAiText;
  hasDefaultImage?: () => Promise<boolean | ComicAiTextSelection>;
  request?: typeof fetch;
};

const LANGUAGES = new Set<string>(EDUCATION_LANGUAGES);

function parseBook(value: Record<string, unknown>): ComicBook | null {
  const book = parseTranslationBook(value);
  const key = value.key;
  return book && typeof key === 'string' && key.length <= 240 && /^\d+(?:\.\d+)*$/.test(key) ? { ...book, key } : null;
}

export function createStudyComicRouter(options: StudyComicOptions, source: ReturnType<typeof createComicSource>) {
  const { store, education } = options;
  const jobs = (viewer?: AbortSignal) => createComicAiJobs(store, education, options.comicAiToken, options.request, options.resolveComicAiText,
    options.hasDefaultImage, { followManualBatchRetry: true, viewer });
  const comicai = jobs();
  const serialize = (stored: ComicRecord | null) => stored && {
    revision: stored.revision, imageRevision: stored.imageRevision, draft: stored.draft, published: stored.published,
  };

  const router = Router();
  router.use(localStudyRequest);
  router.use('/editor', createManualComicRouter(store, education, source, parseBook, async (book, stopActive) => {
    const latest = await comicai.latest(book);
    if (!latest || !comicJobActive(latest)) return;
    if (!stopActive) throw new ComicFailure('busy');
    const url = await comicai.requireUrl();
    const link = await comicai.target(latest.id, url);
    if (link) await comicai.cancel(link, url);
  }));

  router.get('/published', async (req, res, next) => {
    const book = parseTranslationBook(req.query);
    if (!book) { res.sendStatus(400); return; }
    try {
      const [url, hasPreparedEpisodes] = await Promise.all([education.comicAiUrl(), education.library.hasPreparedEpisodes()]);
      const sections = await store.outlineSections(book, url);
      res.set('Cache-Control', 'no-store').json({
        ...sections, comicAiConfigured: Boolean(url), hasPreparedEpisodes,
      } satisfies ComicOutlineStatus);
    } catch (error) { next(error); }
  });

  router.get(['/jobs', '/tasks'], async (req, res, next) => {
    const { ids: raw, active, review } = req.query;
    const ids = typeof raw === 'string' ? raw.split(',') : [];
    if ((raw !== undefined && typeof raw !== 'string') || (review !== undefined && (typeof review !== 'string' || !ids.includes(review)))
        || ids.length > 100 || !ids.every((id) => STUDY_ID.test(id))) {
      res.sendStatus(400); return;
    }
    try {
      const remote = await comicai.list(ids, active === '1');
      if (req.path === '/tasks') {
        const legacy = await store.jobs.tasks(ids, active === '1', typeof review === 'string' ? review : false);
        res.json([...legacy, ...remote.flatMap(({ link, job }) => projectComicAiTasks(link, job)
          .filter(task => task.status !== 'pending' || link.id === review))]);
      } else {
        res.json([...(await store.jobs.list(ids, active === '1')), ...remote.map(({ link, job }) => projectComicAiJob(link, job))]);
      }
    } catch (error) { next(error); }
  });

  router.get(['/tasks/:id/result', '/tasks/:id/art'], async (req, res, next) => {
    const { id } = req.params;
    const task = parseComicAiTask(id);
    if (!task && !STUDY_ID.test(id)) { res.sendStatus(400); return; }
    try {
      if (task) {
        const url = await comicai.requireUrl();
        const link = await comicai.target(task.jobId, url);
        if (!link) { res.sendStatus(404); return; }
        if (req.path.endsWith('/art')) {
          if (!task.page) { res.sendStatus(404); return; }
          res.type('png').set('X-Content-Type-Options', 'nosniff').send(await comicai.art(link, url, task.stage, task.page));
        } else {
          const result = await comicai.result(link, url, task.stage, task.page);
          if (result) res.json(result);
          else res.sendStatus(404);
        }
        return;
      }
      if (req.path.endsWith('/art')) {
        const image = await store.jobs.taskArt(id);
        if (!image) { res.sendStatus(404); return; }
        res.type('png').set('X-Content-Type-Options', 'nosniff').send(image);
      } else {
        const result = await store.jobs.taskResult(id);
        if (!result) { res.sendStatus(404); return; }
        res.json(result);
      }
    } catch (error) { next(error); }
  });

  router.delete(['/jobs/:id', '/tasks/:id'], async (req, res, next) => {
    const { id } = req.params;
    const task = parseComicAiTask(id);
    if (!task && !STUDY_ID.test(id)) { res.sendStatus(400); return; }
    try {
      const url = await education.comicAiUrl();
      const link = url && await comicai.target(task?.jobId ?? id, url);
      if (link) { res.json(await comicai.cancel(link, url)); return; }
      if (task) { res.sendStatus(404); return; }
      const result = await store.jobs.cancel(id, req.path.startsWith('/jobs/'));
      if (!result) { res.sendStatus(409); return; }
      res.json(result.job);
    } catch (error) { next(error); }
  });

  const handle = (work: (book: ComicBook, ...args: Parameters<RequestHandler>) => Promise<void>,
    findBook: (req: Parameters<RequestHandler>[0]) => ComicBook | null | Promise<ComicBook | null> = (req) => parseBook(req.query)): RequestHandler =>
    async (req, res, next) => {
      try {
        const book = await findBook(req);
        if (!book) { res.sendStatus(400); return; }
        await work(book, req, res, next);
      }
      catch (error) {
        const code = comicErrorCode(error);
        res.status(code === 'failed' ? 500 : code === 'comicaiConnection' ? 502 : ['comicai', 'educationLlm', 'educationImage'].includes(code) ? 503 : code === 'outline' ? 422 : 409).json({
          code, ...(error instanceof ComicSourceOcrFailure && { missingPages: error.missingPages }),
        });
      }
    };

  router.post('/tasks/:id/retry', async (req, res, next) => {
    const comicai = jobs(viewerAiSignal(req));
    try {
      const url = await comicai.requireUrl();
      const task = parseComicAiTask(req.params.id);
      const link = task && await comicai.target(task.jobId, url);
      if (!task || !link) { res.sendStatus(404); return; }
      res.status(202).json(await comicai.retry(link, url, task.stage, task.page));
    } catch (error) {
      const code = comicErrorCode(error);
      if (code === 'failed') next(error);
      else res.status(['comicai', 'educationLlm', 'educationImage'].includes(code) ? 503 : code === 'comicaiConnection' ? 502 : 409).json({ code });
    }
  });

  router.get('/pipeline', handle(async (book, _req, res) => {
    const external = await comicai.pipeline(book);
    if (external) { res.json(external); return; }
    const job = await store.jobs.latest(book);
    if (!job) { res.json(null); return; }
    const [tasks, artifacts] = await Promise.all([store.jobs.tasks([job.id], false, true), store.jobs.artifacts(job.id)]);
    res.json({ id: job.id, tasks, artifacts: displayArtifacts(artifacts) } satisfies ComicPipeline);
  }));

  router.post('/pipeline/rework', handle(async (book, req, res) => {
    const comicai = jobs(viewerAiSignal(req));
    const { from, stage, page, value, revision } = req.body ?? {};
    const panelStage = stage === 'image' || stage === 'lettering';
    const invalidPanelValue = value !== undefined && (stage === 'lettering' ||
      (typeof value !== 'string' && (value === null || typeof value !== 'object' || Array.isArray(value))));
    if (typeof from !== 'string' || !STUDY_ID.test(from) ||
        (revision !== null && (typeof revision !== 'string' || !STUDY_ID.test(revision))) ||
        (!panelStage && ![...COMIC_LLM_STAGES, ...COMIC_PRODUCTION_STAGES].some(name => name === stage && name !== 'art')) ||
        (panelStage && (!Number.isSafeInteger(page) || page < 1 || invalidPanelValue))) {
      res.sendStatus(400);
      return;
    }
    const url = await comicai.requireUrl();
    const link = await comicai.target(from, url);
    const stored = await store.get(book);
    if (!link || link.folder !== book.folder || link.filename !== book.filename || link.key !== book.key ||
        (stored?.revision ?? null) !== revision) throw new ComicFailure('changed');
    res.status(202).json(await comicai.rework(link, url, stage as ComicTaskStage, page, value));
  }));

  async function readSaved(book: ComicBook): Promise<ComicSaved> {
    const external = await comicai.latest(book);
    const legacy = external ? null : await store.jobs.latest(book);
    const job = external ?? (legacy && { ...legacy, running: false, resumable: false });
    const stored = await store.get(book);
    const activeJob = external && comicJobActive(external) ? external : null;
    const progress: ComicProgress | null = activeJob
      ? activeJob.phase === 'script' ? { stage: 'script' } : { stage: 'images', done: activeJob.done, total: activeJob.total }
      : null;
    return { record: serialize(stored), progress, error: job?.error ?? null, ...(job ? { job } : {}) };
  }

  async function stale(book: ComicBook) {
    const stored = await store.get(book);
    const expected = stored?.publishedSource ?? stored?.source;
    if (!expected || expected === MANUAL_COMIC_SOURCE) return false;
    try { return !sameComicSource((await source.snapshot(book)).hash, expected); }
    catch (error) {
      if ((error instanceof ComicFailure && error.code === 'changed') ||
          (error instanceof PdfPageEditError && error.code === 'conflict')) return true;
      return null;
    }
  }

  router.get('/saved', handle(async (book, _req, res) => {
    res.json(await readSaved(book));
  }));

  router.get('/freshness', handle(async (book, _req, res) => {
    const result = await stale(book);
    // Older readers enable source links on any successful response with a falsy stale flag.
    res.status(result === null ? 503 : 200).json({ stale: result });
  }));

  router.get('/', handle(async (book, _req, res) => {
    const [section, saved] = await Promise.all([source.section(book), readSaved(book)]);
    res.json({ ...saved, section, stale: !saved.progress && (await stale(book) ?? true) } satisfies ComicStatus);
  }));

  router.post('/', handle(async (book, req, res) => {
    const comicai = jobs(viewerAiSignal(req));
    const { mode, revision, storyboard, language, setId, bookSummary, summaryOrigin } = req.body ?? {};
    if (!['initial', 'rewrite', 'render', 'save', 'resume'].includes(mode) || typeof language !== 'string' ||
        !LANGUAGES.has(language) || (revision !== null && (typeof revision !== 'string' || !STUDY_ID.test(revision)))) {
      res.sendStatus(400);
      return;
    }
    if (bookSummary !== undefined && (typeof bookSummary !== 'string' || bookSummary.includes('\0') ||
      Array.from(bookSummary).length > 24_000)) { res.sendStatus(400); return; }
    if (summaryOrigin !== undefined && summaryOrigin !== 'reader' && summaryOrigin !== 'metadata') { res.sendStatus(400); return; }
    const url = mode === 'save' ? '' : await comicai.requireUrl();
    const previousJob = await comicai.latest(book);
    if (comicJobActive(previousJob)) throw new ComicFailure('busy');
    const stored = await store.get(book);
    if (mode === 'initial' && stored) {
      const section = await source.section(book);
      res.json({ section, record: serialize(stored), progress: null, error: null, stale: false } satisfies ComicStatus);
      return;
    }
    if ((stored?.revision ?? null) !== revision) throw new ComicFailure('changed');
    if (mode === 'resume') {
      if (!previousJob) throw new ComicFailure('changed');
      const link = await comicai.target(previousJob.id, url);
      if (!link) throw new ComicFailure('changed');
      res.status(202).json(await comicai.retry(link, url));
      return;
    }
    if (mode === 'initial' || mode === 'rewrite') {
      if (typeof setId !== 'string' || !STUDY_ID.test(setId)) { res.sendStatus(400); return; }
      const library = await education.library.snapshot(setId);
      if (!library?.episodes.length) throw new ComicFailure('educationSet');
      // Only these two reads are safe to repeat. Admission below may already have created a remote job.
      let snapshot, context;
      try {
        snapshot = await source.snapshot(book, req.get(PDF_PAGE_REVISION_HEADER));
        context = await source.context(book, snapshot.pages);
      } catch (error) {
        // A timed-out read opens the same cooldown as a refused read.
        if (!(error instanceof LibraryOfflineError) || !['cooldown', 'timeout'].includes(error.volumeFailure)) throw error;
        res.set('Retry-After', String(Math.ceil(LIBRARY_VOLUME_COOLDOWN_MS / 1000)))
          .status(503).json({ code: 'sourceCooldown' });
        return;
      }
      res.status(202).json(await comicai.submitProduction(book, url, snapshot.section, language, revision, snapshot.hash, library, context, bookSummary, summaryOrigin));
      return;
    }
    if (mode === 'render' && stored?.published?.assembledPages) {
      if (previousJob?.kind !== 'production') throw new ComicFailure('changed');
      const link = await comicai.target(previousJob.id, url);
      if (!link) throw new ComicFailure('changed');
      const job = storyboard === undefined
        ? await comicai.retry(link, url, 'image')
        : await comicai.rework(link, url, 'storyboard', 0, storyboard);
      res.status(202).json(job);
      return;
    }
    if (mode === 'render' && storyboard === undefined && stored) {
      const section = previousJob?.section ?? await source.section(book);
      const script = parseComicStoryboard(stored.draft, section, stored.draft.characters, true);
      if (!script?.panels.length) throw new ComicFailure('script');
      const settings = await education.get();
      res.status(202).json(await comicai.submit(book, url, { section, language, settings,
        previous: { storyboard: { ...stored.draft, ...script } } }, revision, stored.source, 'art'));
      return;
    }
    const snapshot = await source.snapshot(book);
    const { section } = snapshot;
    const editing = mode === 'render' || mode === 'save';
    const parsed = editing && stored ? parseComicStoryboard(storyboard ?? stored.draft, section, stored.draft.characters) : null;
    if (editing && (!stored || !parsed || !plotEvidenceMatches(parsed.panels, snapshot.pages))) throw new ComicFailure('script');
    const draft = parsed && stored ? { ...stored.draft, ...parsed } : undefined;
    if (editing && stored && !sameComicSource(stored.source, snapshot.hash)) throw new ComicFailure('changed');
    if (mode === 'save' && draft) {
      const saved = await source.commit(book, snapshot, () => store.jobs.guard(book,
        (client) => store.save(book, revision, snapshot.hash, draft, undefined, client)));
      if (!saved) throw new ComicFailure('changed');
      res.sendStatus(204);
      return;
    }
    const [settings, context] = await Promise.all([education.get(), source.context(book, snapshot.pages)]);
    res.status(202).json(await comicai.submit(book, url, { section, language, settings, context,
      ...(draft ? { previous: { storyboard: draft } } : {}) }, revision, snapshot.hash, draft ? 'art' : undefined));
  }));

  router.get('/image/:panel', handle(async (book, req, res) => {
    const revision = req.query.revision;
    const panel = Number(req.params.panel);
    if (typeof revision !== 'string' || !STUDY_ID.test(revision) || !Number.isInteger(panel) || panel < 0 || panel > 5) {
      res.sendStatus(400);
      return;
    }
    const image = await store.image(book, revision, panel);
    if (!image) res.sendStatus(404);
    else res.type('png').set('X-Content-Type-Options', 'nosniff').send(image);
  }));

  router.get('/page/:page', handle(async (book, req, res) => {
    const { revision } = req.query;
    const page = Number(req.params.page);
    if (typeof revision !== 'string' || !STUDY_ID.test(revision) || !Number.isSafeInteger(page) || page < 1) {
      res.sendStatus(400); return;
    }
    const image = await store.assembledPage(book, revision, page);
    if (!image) { res.sendStatus(404); return; }
    res.type('png').set('X-Content-Type-Options', 'nosniff').send(image);
  }));

  router.delete('/', handle(async (book, req, res) => {
    const revision = req.query.revision;
    if (typeof revision !== 'string' || !STUDY_ID.test(revision)) { res.sendStatus(400); return; }
    if (comicJobActive(await comicai.latest(book))) throw new ComicFailure('busy');
    await store.jobs.guard(book, async (client) => {
      if (!await store.remove(book, revision, client)) throw new ComicFailure('changed');
      await store.jobs.clearHistory(book, client);
      await store.comicAiLinks.clear(book, client);
    });
    res.sendStatus(204);
  }));
  return router;
}
