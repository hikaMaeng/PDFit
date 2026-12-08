import { Router, type RequestHandler } from 'express';
import { parseTranslationBook } from '../../common/protocol/page-translation/index.js';
import { COMIC_LLM_STAGES, MAX_COMIC_PANELS, parseComicStoryboard, STUDY_ID, type ComicBook, type ComicLlmStage,
  type ComicPipeline, type ComicProgress, type ComicRecord, type ComicOutlineStatus, type ComicSaved,
  type ComicStatus, type ComicTaskStage } from '../../common/protocol/study-comic/index.js';
import type { BookBotModelConfig } from '../book-bot/types.js';
import type { VisionOcrServer } from '../ocr/visionOcr.js';
import { localStudyRequest } from './educationRouter.js';
import type { StudyEducationStore } from './educationStore.js';
import type { ComicImageModel } from './generate.js';
import { MANUAL_COMIC_SOURCE, SAVED_COMIC_DRAFT_VERSION } from './jobs.js';
import { createManualComicRouter } from './manual.js';
import { displayArtifacts } from './pipeline.js';
import { plotEvidenceMatches } from '../../common/protocol/study-comic/plot.js';
import { ComicFailure, type createComicSource } from './source.js';
import type { StudyComicStore } from './store.js';
import { comicErrorCode, comicJobActive, createStudyComicWorkers } from './workers.js';

export type StudyComicOptions = {
  store: StudyComicStore;
  education: StudyEducationStore;
  resolveScriptModel: () => Promise<BookBotModelConfig | null>;
  resolveImageModel: () => Promise<ComicImageModel | null>;
  resolveVisionModel: () => Promise<VisionOcrServer | null>;
  request?: typeof fetch;
};

const LANGUAGES = new Set(['en', 'ko', 'zh', 'es', 'hi', 'ar', 'fr', 'pt', 'ru', 'ms', 'bn', 'ja']);

function parseBook(value: Record<string, unknown>): ComicBook | null {
  const book = parseTranslationBook(value);
  const key = value.key;
  return book && typeof key === 'string' && key.length <= 240 && /^\d+(?:\.\d+)*$/.test(key) ? { ...book, key } : null;
}

export function createStudyComicRouter(options: StudyComicOptions, source: ReturnType<typeof createComicSource>) {
  const { store, education } = options;
  const workers = createStudyComicWorkers(options, source);
  const serialize = (stored: ComicRecord | null) => stored && {
    revision: stored.revision, imageRevision: stored.imageRevision, draft: stored.draft, published: stored.published,
  };

  const router = Router();
  router.use(localStudyRequest);
  router.use('/editor', createManualComicRouter(store, education, source, parseBook, workers.cancel));

  router.get('/published', async (req, res, next) => {
    const book = parseTranslationBook(req.query);
    if (!book) { res.sendStatus(400); return; }
    try {
      res.set('Cache-Control', 'no-store').json({ published: await store.publishedSections(book) } satisfies ComicOutlineStatus);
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
      const result = req.path === '/tasks' ? await store.jobs.tasks(ids, active === '1', typeof review === 'string' ? review : false) : await store.jobs.list(ids, active === '1');
      res.json(result);
    } catch (error) { next(error); }
  });

  router.get(['/tasks/:id/result', '/tasks/:id/art'], async (req, res, next) => {
    const { id } = req.params;
    if (!STUDY_ID.test(id)) { res.sendStatus(400); return; }
    try {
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
    if (!STUDY_ID.test(id)) { res.sendStatus(400); return; }
    try {
      const result = await store.jobs.cancel(id, req.path.startsWith('/jobs/'));
      if (!result) { res.sendStatus(409); return; }
      workers.cancel(result.tasks);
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
        res.status(code === 'failed' ? 500 : code === 'outline' ? 422 : 409).json({ code });
      }
    };

  async function resumeJob(book: ComicBook, jobId: string, taskId?: string) {
    if (await store.jobs.usesSavedDraft(jobId)) return store.jobs.resume(book, jobId, null, taskId);
    const snapshot = await source.snapshot(book);
    return source.commit(book, snapshot, () => store.jobs.resume(book, jobId, snapshot, taskId));
  }

  router.post('/tasks/:id/retry', handle(async (book, req, res) => {
    const id = String(req.params.id);
    const task = await store.jobs.taskBook(id);
    if (!task) { res.sendStatus(404); return; }
    const job = await resumeJob(book, task.jobId, id);
    workers.wake(job);
    res.status(202).json(job);
  }, (req) => {
    const id = String(req.params.id);
    return STUDY_ID.test(id) ? store.jobs.taskBook(id) : null;
  }));

  router.get('/pipeline', handle(async (book, _req, res) => {
    const job = await store.jobs.latest(book);
    if (!job) { res.json(null); return; }
    const [tasks, artifacts] = await Promise.all([store.jobs.tasks([job.id], false, true), store.jobs.artifacts(job.id)]);
    res.json({ id: job.id, tasks, artifacts: displayArtifacts(artifacts) } satisfies ComicPipeline);
  }));

  router.post('/pipeline/rework', handle(async (book, req, res) => {
    const { from, stage, page, value, revision } = req.body ?? {};
    const panelStage = stage === 'image' || stage === 'lettering';
    if (typeof from !== 'string' || !STUDY_ID.test(from) ||
        (revision !== null && (typeof revision !== 'string' || !STUDY_ID.test(revision))) ||
        (!panelStage && !COMIC_LLM_STAGES.includes(stage as ComicLlmStage)) ||
        (panelStage && (!Number.isInteger(page) || page < 1 || page > MAX_COMIC_PANELS ||
          (value !== undefined && (stage === 'lettering' || typeof value !== 'string'))))) {
      res.sendStatus(400);
      return;
    }
    const settings = await education.get();
    const base = { book, revision, language: 'ko', settings };
    const work = async () => {
      if (panelStage && await store.jobs.usesSavedDraft(from)) {
        const [stored, previous] = await Promise.all([store.get(book), store.jobs.latest(book)]);
        if (!stored || previous?.id !== from) throw new ComicFailure('changed');
        return store.jobs.rework({ ...base, section: previous.section, version: SAVED_COMIC_DRAFT_VERSION, source: stored.source },
          from, stage, page, value);
      }
      const snapshot = await source.snapshot(book);
      const input = { ...base, section: snapshot.section, version: snapshot.version, source: snapshot.hash };
      return source.commit(book, snapshot, () => store.jobs.rework(input, from, stage as ComicTaskStage, page, value));
    };
    const job = await work();
    workers.wake(job);
    res.status(202).json(job);
  }));

  async function readSaved(book: ComicBook): Promise<ComicSaved> {
    const [stored, job] = await Promise.all([store.get(book), store.jobs.latest(book)]);
    const activeJob = job && comicJobActive(job) ? job : null;
    const progress: ComicProgress | null = activeJob
      ? activeJob.phase === 'script' ? { stage: 'script' } : { stage: 'images', done: activeJob.done, total: activeJob.total }
      : null;
    return { record: serialize(stored), progress, error: job?.error ?? null, ...(job ? { job } : {}) };
  }

  async function stale(book: ComicBook) {
    const stored = await store.get(book);
    const expected = stored?.publishedSource ?? stored?.source;
    if (expected === MANUAL_COMIC_SOURCE) return false;
    return Boolean(expected) && await source.snapshot(book).then((snapshot) => snapshot.hash !== expected, () => true);
  }

  router.get('/saved', handle(async (book, _req, res) => {
    res.json(await readSaved(book));
  }));

  router.get('/freshness', handle(async (book, _req, res) => {
    res.json({ stale: await stale(book) });
  }));

  router.get('/', handle(async (book, _req, res) => {
    const [section, saved] = await Promise.all([source.section(book), readSaved(book)]);
    res.json({ ...saved, section, stale: !saved.progress && await stale(book) } satisfies ComicStatus);
  }));

  router.post('/', handle(async (book, req, res) => {
    const { mode, revision, storyboard, language } = req.body ?? {};
    if (!['initial', 'rewrite', 'render', 'save', 'resume'].includes(mode) || typeof language !== 'string' ||
        !LANGUAGES.has(language) || (revision !== null && (typeof revision !== 'string' || !STUDY_ID.test(revision)))) {
      res.sendStatus(400);
      return;
    }
    const [stored, previousJob] = await Promise.all([store.get(book), store.jobs.latest(book)]);
    if (comicJobActive(previousJob)) throw new ComicFailure('busy');
    if (mode === 'initial' && stored) {
      const section = await source.section(book);
      res.json({ section, record: serialize(stored), progress: null, error: null, stale: false } satisfies ComicStatus);
      return;
    }
    if ((stored?.revision ?? null) !== revision) throw new ComicFailure('changed');
    if (mode === 'resume') {
      if (!previousJob) throw new ComicFailure('changed');
      const job = await resumeJob(book, previousJob.id);
      workers.wake(job);
      res.status(202).json(job);
      return;
    }
    if (mode === 'render' && storyboard === undefined && stored) {
      const section = previousJob?.section ?? await source.section(book);
      const script = parseComicStoryboard(stored.draft, section, stored.draft.characters, true);
      if (!script?.panels.length) throw new ComicFailure('script');
      const settings = await education.get();
      const job = await store.jobs.enqueue({ book, section, revision, language, settings,
        version: SAVED_COMIC_DRAFT_VERSION, source: stored.source }, { ...stored.draft, ...script });
      workers.wake(job);
      res.status(202).json(job);
      return;
    }
    const snapshot = await source.snapshot(book);
    const { section } = snapshot;
    const editing = mode === 'render' || mode === 'save';
    const parsed = editing && stored ? parseComicStoryboard(storyboard ?? stored.draft, section, stored.draft.characters) : null;
    if (editing && (!stored || !parsed || !plotEvidenceMatches(parsed.panels, snapshot.pages))) throw new ComicFailure('script');
    const draft = parsed && stored ? { ...stored.draft, ...parsed } : undefined;
    if (editing && stored?.source !== snapshot.hash) throw new ComicFailure('changed');
    if (mode === 'save' && draft) {
      const saved = await source.commit(book, snapshot, () => store.jobs.guard(book,
        (client) => store.save(book, revision, snapshot.hash, draft, undefined, client)));
      if (!saved) throw new ComicFailure('changed');
      res.sendStatus(204);
      return;
    }
    const settings = await education.get();
    const job = await store.jobs.enqueue({
      book, section, source: snapshot.hash, version: snapshot.version, revision, language, settings,
    }, draft);
    workers.wake(job);
    res.status(202).json(job);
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

  router.delete('/', handle(async (book, req, res) => {
    const revision = req.query.revision;
    if (typeof revision !== 'string' || !STUDY_ID.test(revision)) { res.sendStatus(400); return; }
    await store.jobs.guard(book, async (client) => {
      if (!await store.remove(book, revision, client)) throw new ComicFailure('changed');
      await store.jobs.clearHistory(book, client);
    });
    res.sendStatus(204);
  }));
  return router;
}
