import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import { plotEvidenceMatches, plotsNeedEvidence } from '../../common/protocol/study-comic/plot.js';
import sharp from 'sharp';
import { MAX_COMIC_PANELS, parseComicBalloonRects, parseComicStoryboard, STUDY_COMIC_IMAGE_BYTES, STUDY_ID,
  type ComicBook, type ComicEditorSnapshot, type ComicLettering, type ComicPanel } from '../../common/protocol/study-comic/index.js';
import { clearBalloonInk, type LetteredArt } from './balloons.js';
import type { StudyEducationStore } from './educationStore.js';
import { comicCast } from '@comicai/core/storyboard';
import { MANUAL_COMIC_SOURCE, SAVED_COMIC_DRAFT_VERSION, type ManualComicPage } from './jobs.js';
import { ComicFailure, type createComicSource } from './source.js';
import type { StudyComicStore } from './store.js';
import { comicErrorCode } from './workers.js';

type Stored = NonNullable<Awaited<ReturnType<StudyComicStore['get']>>>;
const upload = multer({ storage: multer.memoryStorage(),
  limits: { fileSize: STUDY_COMIC_IMAGE_BYTES, files: MAX_COMIC_PANELS, fields: 1, fieldSize: 128 * 1024 } }).array('image', MAX_COMIC_PANELS);
const readUpload: RequestHandler = (req, res, next) => upload(req, res, (error) => {
  if (error) res.status(400).json({ code: 'upload' });
  else next();
});
const isRevision = (value: unknown): value is string => typeof value === 'string' && STUDY_ID.test(value);
const isAttempt = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value);
const validPage = (page: unknown): page is number => typeof page === 'number' && Number.isInteger(page) && page >= 1 && page <= MAX_COMIC_PANELS;
const speakerOrder = (panel: ComicPanel) => JSON.stringify(panel.dialogue.map(({ speaker }) => speaker));

function matchingPublication(stored: Stored, index: number) {
  const panel = stored.draft.panels[index];
  const original = stored.published?.panels[index];
  return panel && original && original.scene === panel.scene && JSON.stringify(original.cast) === JSON.stringify(panel.cast)
    ? original : null;
}

async function normalizeUpload(buffer: Buffer) {
  try {
    const image = sharp(buffer, { limitInputPixels: 16_000_000 });
    const { format } = await image.metadata();
    if (format !== 'png' && format !== 'jpeg' && format !== 'webp') throw new ComicFailure('upload');
    return await image.rotate().resize(2048, 2048, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  } catch (error) {
    throw new ComicFailure('upload', error);
  }
}

export function createManualComicRouter(store: StudyComicStore, education: StudyEducationStore,
  source: ReturnType<typeof createComicSource>, parseBook: (query: Record<string, unknown>) => ComicBook | null,
  cancel: (tasks: Array<{ id: string; slot: number | null }>) => void) {
  const router = Router();
  const handle = (work: (book: ComicBook, ...args: Parameters<RequestHandler>) => Promise<void>): RequestHandler =>
    async (req, res, next) => {
      try {
        const book = parseBook(req.query);
        if (!book) { res.sendStatus(400); return; }
        await work(book, req, res, next);
      } catch (error) {
        const code = comicErrorCode(error);
        res.status(code === 'failed' ? 500 : code === 'upload' || code === 'script' ? 422 : 409).json({ code });
      }
    };

  async function artwork(book: ComicBook, stored: Stored, page: number) {
    const generated = await store.jobs.editorArtwork(book, stored.revision, page);
    if (generated) return generated;
    const original = matchingPublication(stored, page - 1);
    const image = original && await store.image(book, stored.revision, page - 1);
    return image ? { id: null, image, sourceComposed: false, artReview: null, lettered: original.composedLettering ? image : null, composed: original.composedLettering === true, balloons: original.balloons ?? null } : null;
  }

  router.get('/', handle(async (book, _req, res) => {
    const stored = await store.get(book);
    if (stored) {
      const generated = await store.jobs.editorImages(book, stored.revision);
      const pages = stored.draft.panels.map((_, index) => {
        const match = generated.find(({ page }) => page === index + 1);
        const original = matchingPublication(stored, index);
        return { hasImage: Boolean((match && !match.candidate) || original),
          balloons: match && !match.candidate ? match.balloons : original?.balloons ?? null,
          ...(match?.candidate && { candidate: match.candidate }) };
      });
      res.json({ revision: stored.revision, draft: stored.draft, pages } satisfies ComicEditorSnapshot);
      return;
    }
    const [section, settings] = await Promise.all([source.section(book), education.get()]);
    res.json({ revision: null, draft: { title: section.title, characters: comicCast(settings, true),
      background: settings.background, panels: [] }, pages: [] } satisfies ComicEditorSnapshot);
  }));

  router.get('/art/:page', handle(async (book, req, res) => {
    const page = Number(req.params.page);
    if (!validPage(page) || !isRevision(req.query.revision)) { res.sendStatus(400); return; }
    const stored = await store.get(book);
    const saved = stored?.revision === req.query.revision && await artwork(book, stored, page);
    if (!saved) { res.sendStatus(404); return; }
    res.type('png').set('X-Content-Type-Options', 'nosniff').send(saved.composed && saved.lettered ? saved.lettered : saved.image);
  }));

  router.get('/candidate/:page', handle(async (book, req, res) => {
    const page = Number(req.params.page);
    const { revision, attempt } = req.query;
    if (!validPage(page) || !isRevision(revision) || !isAttempt(attempt)) { res.sendStatus(400); return; }
    const stored = await store.get(book);
    const image = stored?.revision === revision && await store.jobs.editorCandidate(book, revision, page, attempt);
    if (!image) { res.sendStatus(404); return; }
    res.type('png').set('Cache-Control', 'no-store').set('X-Content-Type-Options', 'nosniff').send(image);
  }));

  router.get('/lettering/:page', handle(async (book, req, res) => {
    const page = Number(req.params.page);
    const stored = await store.get(book);
    const saved = stored && validPage(page) ? await artwork(book, stored, page) : null;
    if (!stored || !saved?.id) { res.sendStatus(404); return; }
    res.json({ revision: stored.revision, balloons: saved.balloons } satisfies ComicLettering);
  }));

  router.put('/lettering/:page', handle(async (book, req, res) => {
    const page = Number(req.params.page);
    const { revision, balloons, clearInk } = req.body ?? {};
    if (!validPage(page) || !isRevision(revision) || typeof clearInk !== 'boolean') { res.sendStatus(400); return; }
    const stored = await store.get(book);
    const panel = stored?.draft.panels[page - 1];
    if (!stored || stored.revision !== revision || !panel) throw new ComicFailure('changed');
    const positions = parseComicBalloonRects(balloons, panel.dialogue.length);
    if (!positions) throw new ComicFailure('balloonVision');
    const saved = await artwork(book, stored, page);
    if (!saved?.id) throw new ComicFailure('image');
    const canvas = saved.composed ? saved.lettered : null;
    const image = clearInk ? await clearBalloonInk(canvas ?? saved.image, positions) ?? canvas : canvas;
    cancel([await store.jobs.setLettering(book, saved.id, revision, page, stored.draft, { image, balloons: positions, composed: saved.composed })]);
    res.sendStatus(204);
  }));

  router.post('/', readUpload, handle(async (book, req, res) => {
    let input;
    try { input = JSON.parse(req.body?.edit); } catch { throw new ComicFailure('script'); }
    const { revision, storyboard, pages, language, stopActive = false } = input ?? {};
    if ((revision !== null && !isRevision(revision)) || !Array.isArray(pages) || typeof language !== 'string' ||
        !/^[a-z]{2}$/.test(language) || typeof stopActive !== 'boolean') { res.sendStatus(400); return; }
    const [section, stored, settings] = await Promise.all([source.section(book), store.get(book), education.get()]);
    if ((stored?.revision ?? null) !== revision) throw new ComicFailure('changed');
    const characters = stored?.draft.characters ?? comicCast(settings, true);
    const parsed = parseComicStoryboard(storyboard, section, characters, true);
    if (!parsed || parsed.panels.length !== pages.length) throw new ComicFailure('script');
    const addedPlots = plotsNeedEvidence(parsed.panels, stored?.draft.panels);
    if (addedPlots.length && !plotEvidenceMatches(addedPlots, (await source.snapshot(book)).pages)) throw new ComicFailure('script');
    const draft = { ...parsed, characters, background: stored?.draft.background ?? settings.background };
    const files = (req.files ?? []) as Express.Multer.File[];
    const result: ManualComicPage[] = [];
    const retained = new Set<number>();
    let usedFiles = 0;
    for (const [index, page] of pages.entries()) {
      if (!page || typeof page.upload !== 'boolean' || typeof page.clearInk !== 'boolean' ||
          (page.from !== null && (!validPage(page.from) || !stored?.draft.panels[page.from - 1] || retained.has(page.from)))) {
        throw new ComicFailure('script');
      }
      if (page.from !== null) retained.add(page.from);
      if (page.candidate !== undefined) {
        const choice = page.candidate;
        if (!choice || !isAttempt(choice.attempt) || typeof choice.use !== 'boolean' || page.upload || !page.from
          || page.balloons != null) throw new ComicFailure('script');
        result.push({ candidate: { from: page.from, attempt: choice.attempt, use: choice.use } });
        continue;
      }
      const previous = !page.upload && stored && page.from !== null ? await artwork(book, stored, page.from) : null;
      const incoming = page.upload ? files[usedFiles++] : undefined;
      if (page.upload && !incoming) throw new ComicFailure('upload');
      const image = incoming ? await normalizeUpload(incoming.buffer) : previous?.image;
      if (!image) {
        result.push(null);
        continue;
      }
      const panel = draft.panels[index]!;
      let lettering: LetteredArt | null = panel.dialogue.length ? null : { image: null, balloons: [] };
      if (page.balloons !== undefined && page.balloons !== null) {
        const balloons = parseComicBalloonRects(page.balloons, panel.dialogue.length);
        if (!balloons) throw new ComicFailure('balloonVision');
        const canvas = previous?.composed ? previous.lettered : null;
        lettering = { balloons, image: page.clearInk ? await clearBalloonInk(canvas ?? image, balloons) ?? canvas : canvas, composed: Boolean(canvas) };
      } else if (page.balloons === undefined && previous?.balloons && stored &&
          speakerOrder(stored.draft.panels[page.from - 1]!) === speakerOrder(panel)) {
        lettering = { balloons: previous.balloons, image: previous.lettered, composed: previous.composed };
      }
      result.push({ image, lettering, sourceComposed: previous?.sourceComposed, artReview: previous?.artReview });
    }
    if (usedFiles !== files.length) throw new ComicFailure('upload');
    const save = () => store.jobs.saveManual({ book, section, revision, settings, language,
      version: SAVED_COMIC_DRAFT_VERSION, source: stored?.source ?? MANUAL_COMIC_SOURCE }, draft, result, stopActive);
    if (stored && stored.source !== MANUAL_COMIC_SOURCE && result.some(page => page && 'candidate' in page && page.candidate.use)) {
      const snapshot = await source.snapshot(book);
      if (snapshot.hash !== stored.source) throw new ComicFailure('changed');
      cancel(await source.commit(book, snapshot, save));
    } else cancel(await save());
    res.sendStatus(204);
  }));

  return router;
}
