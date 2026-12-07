import { Router, type RequestHandler } from 'express';
import { parseTranslationBook } from '../../common/protocol/page-translation/index.js';
import { parseComicStoryboard, STUDY_ID, type ComicBook, type ComicProgress, type ComicRecord,
  type ComicOutlineStatus, type ComicSaved, type ComicStatus } from '../../common/protocol/study-comic/index.js';
import type { BookBotModelConfig } from '../book-bot/types.js';
import { localStudyRequest } from './educationRouter.js';
import type { StudyEducationStore } from './educationStore.js';
import type { ComicImageModel } from './generate.js';
import { ComicFailure, type createComicSource } from './source.js';
import type { StudyComicStore } from './store.js';
import { comicErrorCode, comicJobActive, createStudyComicWorkers } from './workers.js';

export type StudyComicOptions = {
  store: StudyComicStore;
  education: StudyEducationStore;
  resolveScriptModel: () => Promise<BookBotModelConfig | null>;
  resolveImageModel: () => Promise<ComicImageModel | null>;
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
  const serialize = (stored: ComicRecord | null) => stored && { revision: stored.revision, draft: stored.draft, published: stored.published };

  const router = Router();
  router.use(localStudyRequest);

  router.get('/published', async (req, res, next) => {
    const book = parseTranslationBook(req.query);
    if (!book) { res.sendStatus(400); return; }
    try {
      res.json({ published: await store.publishedSections(book) } satisfies ComicOutlineStatus);
    } catch (error) { next(error); }
  });

  router.get('/jobs', async (req, res, next) => {
    const { ids: raw, active } = req.query;
    const ids = typeof raw === 'string' ? raw.split(',') : [];
    if ((raw !== undefined && typeof raw !== 'string') || ids.length > 100 || !ids.every((id) => STUDY_ID.test(id))) {
      res.sendStatus(400); return;
    }
    try { res.json(await store.jobs.list(ids, active === '1')); } catch (error) { next(error); }
  });

  router.delete('/jobs/:id', async (req, res, next) => {
    const { id } = req.params;
    if (!STUDY_ID.test(id)) { res.sendStatus(400); return; }
    try {
      const job = await store.jobs.cancel(id);
      if (!job) { res.sendStatus(409); return; }
      workers.cancel(id);
      res.json(job);
    } catch (error) { next(error); }
  });

  const handle = (work: (book: ComicBook, ...args: Parameters<RequestHandler>) => Promise<void>): RequestHandler =>
    async (req, res, next) => {
      const book = parseBook(req.query);
      if (!book) { res.sendStatus(400); return; }
      try { await work(book, req, res, next); }
      catch (error) {
        const code = comicErrorCode(error);
        res.status(code === 'failed' ? 500 : code === 'outline' ? 422 : 409).json({ code });
      }
    };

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
    if (!['initial', 'rewrite', 'render', 'save'].includes(mode) || typeof language !== 'string' ||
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
    const snapshot = await source.snapshot(book);
    const { section } = snapshot;
    const editing = mode === 'render' || mode === 'save';
    const parsed = editing && stored ? parseComicStoryboard(storyboard ?? stored.draft, section, stored.draft.characters) : null;
    if (editing && (!stored || !parsed)) throw new ComicFailure('script');
    const draft = parsed && stored ? { ...stored.draft, ...parsed } : undefined;
    if (editing && stored?.source !== snapshot.hash) throw new ComicFailure('changed');
    if (mode === 'save' && draft) {
      const saved = await source.commit(book, snapshot, () => store.jobs.guard(book,
        (client) => store.save(book, revision, snapshot.hash, draft, undefined, client)));
      if (!saved) throw new ComicFailure('changed');
      res.sendStatus(204);
      return;
    }
    const settings = draft ? null : await education.get();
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
