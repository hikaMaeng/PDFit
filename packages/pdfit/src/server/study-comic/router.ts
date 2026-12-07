import { Router, type RequestHandler } from 'express';
import { parseTranslationBook } from '../../common/protocol/page-translation/index.js';
import { parseComicStoryboard, STUDY_ID, type ComicBook, type ComicError, type ComicProgress, type ComicRecord,
  type ComicOutlineStatus, type ComicSection, type ComicStatus, type ComicStoryboard } from '../../common/protocol/study-comic/index.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import type { BookBotModelConfig } from '../book-bot/types.js';
import { localStudyRequest } from './educationRouter.js';
import type { StudyEducationStore } from './educationStore.js';
import { generateComicImage, generateComicStoryboard, type ComicImageModel } from './generate.js';
import { ComicFailure, type createComicSource } from './source.js';
import type { StudyComicStore } from './store.js';

export type StudyComicOptions = {
  store: StudyComicStore;
  education: StudyEducationStore;
  resolveScriptModel: () => Promise<BookBotModelConfig | null>;
  resolveImageModel: () => Promise<ComicImageModel | null>;
  request?: typeof fetch;
};

type Job = { section: ComicSection; progress: ComicProgress; record: ComicRecord | null };
const MAX_PARALLEL_JOBS = 1;
const MAX_TRACKED_FAILURES = 64;
const LANGUAGES = new Set(['en', 'ko', 'zh', 'es', 'hi', 'ar', 'fr', 'pt', 'ru', 'ms', 'bn', 'ja']);

function parseBook(value: Record<string, unknown>): ComicBook | null {
  const book = parseTranslationBook(value);
  const key = value.key;
  return book && typeof key === 'string' && key.length <= 240 && /^\d+(?:\.\d+)*$/.test(key) ? { ...book, key } : null;
}

function errorCode(error: unknown): ComicError {
  if (error instanceof ComicFailure) return error.code;
  if (error instanceof PdfPageEditError) return 'changed';
  console.warn('[study-comic] Operation failed:', error instanceof Error ? error.name : 'Error');
  return 'failed';
}

export function createStudyComicRouter(options: StudyComicOptions, source: ReturnType<typeof createComicSource>) {
  const { store, education, request = fetch } = options;
  const jobs = new Map<string, Job>();
  const failures = new Map<string, ComicError>();
  const keyFor = ({ folder, filename, key }: ComicBook) => JSON.stringify([folder, filename, key]);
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

  const handle = (work: (book: ComicBook, key: string, ...args: Parameters<RequestHandler>) => Promise<void>): RequestHandler =>
    async (req, res, next) => {
      const book = parseBook(req.query);
      if (!book) { res.sendStatus(400); return; }
      try { await work(book, keyFor(book), req, res, next); }
      catch (error) {
        const code = errorCode(error);
        res.status(code === 'failed' ? 500 : code === 'outline' ? 422 : 409).json({ code });
      }
    };

  router.get('/', handle(async (book, key, _req, res) => {
    const active = jobs.get(key);
    if (active) {
      res.json({ ...active, error: null, stale: false } satisfies ComicStatus);
      return;
    }
    const [section, stored] = await Promise.all([source.section(book), store.get(book)]);
    const expected = stored?.publishedSource ?? stored?.source;
    const fresh = expected ? await source.snapshot(book).then((snap) => snap.hash === expected, () => false) : true;
    res.json({ section, record: serialize(stored), progress: null, error: failures.get(key) ?? null, stale: !fresh } satisfies ComicStatus);
  }));

  router.post('/', handle(async (book, key, req, res) => {
    const { mode, revision, storyboard, language } = req.body ?? {};
    if (!['initial', 'rewrite', 'render', 'save'].includes(mode) || typeof language !== 'string' ||
        !LANGUAGES.has(language) || (revision !== null && (typeof revision !== 'string' || !STUDY_ID.test(revision)))) {
      res.sendStatus(400);
      return;
    }
    if (jobs.has(key) || (mode !== 'save' && jobs.size >= MAX_PARALLEL_JOBS)) throw new ComicFailure('busy');
    const [section, stored] = await Promise.all([source.section(book), store.get(book)]);
    if (jobs.has(key) || (mode !== 'save' && jobs.size >= MAX_PARALLEL_JOBS)) throw new ComicFailure('busy');
    if (mode === 'initial' && stored) {
      res.json({ section, record: serialize(stored), progress: null, error: null, stale: false } satisfies ComicStatus);
      return;
    }
    if ((stored?.revision ?? null) !== revision) throw new ComicFailure('changed');
    const editing = mode === 'render' || mode === 'save';
    const parsed = editing && stored ? parseComicStoryboard(storyboard ?? stored.draft, section, stored.draft.characters) : null;
    if (editing && (!stored || !parsed)) throw new ComicFailure('script');
    const job: Job = { section, record: serialize(stored), progress: { stage: 'script' } };
    jobs.set(key, job);
    failures.delete(key);

    const run = async () => {
      try {
        const snapshot = await source.snapshot(book);
        if (JSON.stringify(section) !== JSON.stringify(snapshot.section)) throw new ComicFailure('changed');
        if (editing && stored?.source !== snapshot.hash) throw new ComicFailure('changed');
        const image = mode === 'save' ? null : await options.resolveImageModel();
        if (mode !== 'save' && !image) throw new ComicFailure('config');
        let draft: ComicStoryboard;
        if (parsed && stored) draft = { ...stored.draft, ...parsed };
        else {
          const script = await options.resolveScriptModel();
          if (!script) throw new ComicFailure('config');
          const settings = await education.get();
          draft = await generateComicStoryboard(request, script, snapshot.section, snapshot.pages, language, settings);
        }
        const draftRevision = await source.commit(book, snapshot, () => store.save(book, revision, snapshot.hash, draft));
        if (!draftRevision) throw new ComicFailure('changed');
        job.record = { revision: draftRevision, draft, published: stored?.published ?? null };
        if (!image) return;

        const images: Buffer[] = [];
        for (const [index, panel] of draft.panels.entries()) {
          job.progress = { stage: 'images', done: index, total: draft.panels.length };
          images.push(await generateComicImage(request, image, panel, draft, `${snapshot.hash}:${draftRevision}:${index}`));
        }
        const saved = await source.commit(book, snapshot, () => store.save(book, draftRevision, snapshot.hash, draft, { storyboard: draft, images }));
        if (!saved) throw new ComicFailure('changed');
      } catch (error) {
        if (mode === 'save') throw error;
        if (failures.size >= MAX_TRACKED_FAILURES) failures.delete(failures.keys().next().value!);
        failures.set(key, errorCode(error));
      } finally { jobs.delete(key); }
    };
    if (mode === 'save') {
      await run();
      res.sendStatus(204);
      return;
    }
    void run();
    res.status(202).json({ ...job, error: null, stale: false } satisfies ComicStatus);
  }));

  router.get('/image/:panel', handle(async (book, _key, req, res) => {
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

  router.delete('/', handle(async (book, key, req, res) => {
    const revision = req.query.revision;
    if (typeof revision !== 'string' || !STUDY_ID.test(revision)) { res.sendStatus(400); return; }
    if (jobs.has(key)) throw new ComicFailure('busy');
    if (!await store.remove(book, revision)) throw new ComicFailure('changed');
    failures.delete(key);
    res.sendStatus(204);
  }));
  return router;
}
