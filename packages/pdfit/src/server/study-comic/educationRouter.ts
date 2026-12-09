import { Router, raw, type RequestHandler } from 'express';
import sharp from 'sharp';
import { parseEducationCharacter, parseStudyComicAiUrl, STUDY_EDUCATION_COMICAI_ROUTE, type StudyComicAiSettings, STUDY_EDUCATION_PHOTO_BYTES, STUDY_EDUCATION_BACKGROUND_LIMIT, STUDY_ID } from '../../common/protocol/study-comic/index.js';
import type { StudyEducationStore } from './educationStore.js';
import { comicAiClient } from './comicAiClient.js';
import { comicErrorCode } from './source.js';
import { createEducationLibraryRouter } from './educationLibraryRouter.js';
import type { ResolveComicAiText } from '../../common/protocol/study-comic/education.js';

export const localStudyRequest: RequestHandler = (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const origin = req.get('origin');
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== req.get('host'))) { res.sendStatus(403); return; }
  next();
};

export function createStudyEducationRouter(store: StudyEducationStore, token?: string, request?: typeof fetch, resolveText?: ResolveComicAiText) {
  const router = Router();
  router.use(localStudyRequest);
  router.use('/library', createEducationLibraryRouter(store, token, request, resolveText));
  router.get(STUDY_EDUCATION_COMICAI_ROUTE + '/layouts/:layout', async (req, res) => {
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(req.params.layout)) { res.sendStatus(400); return; }
    try {
      const url = await store.comicAiUrl();
      if (!url) { res.sendStatus(503); return; }
      const preview = await comicAiClient(url, token, request).layout(req.params.layout);
      res.type('png').set('X-Content-Type-Options', 'nosniff').send(preview);
    } catch { res.sendStatus(502); }
  });
  router.get(STUDY_EDUCATION_COMICAI_ROUTE + '/sets', async (_req, res) => {
    try {
      res.json({ sets: await store.library.list() });
    } catch (error) { res.status(502).json({ code: comicErrorCode(error) }); }
  });
  router.param('character', (req, res, next, id) => { if (STUDY_ID.test(id)) next(); else res.sendStatus(400); });
  router.param('photo', (req, res, next, id) => { if (STUDY_ID.test(id)) next(); else res.sendStatus(400); });

  router.get('/', async (_req, res, next) => {
    try { res.json(await store.get()); } catch (error) { next(error); }
  });
  router.get(STUDY_EDUCATION_COMICAI_ROUTE, async (_req, res, next) => {
    try { res.json({ url: await store.comicAiUrl() } satisfies StudyComicAiSettings); } catch (error) { next(error); }
  });
  router.put(STUDY_EDUCATION_COMICAI_ROUTE, async (req, res, next) => {
    const url = parseStudyComicAiUrl(req.body?.url);
    if (url === null) { res.sendStatus(400); return; }
    try {
      await store.setComicAiUrl(url);
      res.json({ url } satisfies StudyComicAiSettings);
    } catch (error) { next(error); }
  });
  router.put('/background', async (req, res, next) => {
    const background = req.body?.background;
    if (typeof background !== 'string' || background.length > STUDY_EDUCATION_BACKGROUND_LIMIT || background.includes('\0')) { res.sendStatus(400); return; }
    try { await store.setBackground(background.trim()); res.sendStatus(204); } catch (error) { next(error); }
  });
  router.post('/characters', saveCharacter(false));
  router.put('/characters/:character', saveCharacter(true));

  function saveCharacter(existing: boolean): RequestHandler {
    return async (req, res, next) => {
      const character = parseEducationCharacter(req.body);
      if (!character) { res.sendStatus(400); return; }
      try {
        const id = await store.saveCharacter(character, existing ? req.params.character : undefined);
        if (!id) res.sendStatus(404);
        else res.status(existing ? 200 : 201).json({ id });
      } catch (error) { next(error); }
    };
  }
  router.delete('/characters/:character', async (req, res, next) => {
    try { res.sendStatus(await store.removeCharacter(req.params.character) ? 204 : 404); } catch (error) { next(error); }
  });
  router.post('/characters/:character/photos', raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: STUDY_EDUCATION_PHOTO_BYTES }),
    async (req, res, next) => {
      if (!Buffer.isBuffer(req.body)) { res.sendStatus(415); return; }
      let photo: Buffer;
      try {
        const image = sharp(req.body, { limitInputPixels: 20_000_000 });
        const { format } = await image.metadata();
        if (format !== 'png' && format !== 'jpeg' && format !== 'webp') { res.sendStatus(415); return; }
        photo = await image.rotate().resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
      } catch { res.sendStatus(415); return; }
      try {
        const id = await store.addPhoto(req.params.character, photo);
        if (!id) res.sendStatus(404);
        else res.status(201).json({ id });
      } catch (error) { next(error); }
    });
  router.get('/characters/:character/photos/:photo', async (req, res, next) => {
    try {
      const photo = await store.photo(req.params.character, req.params.photo);
      if (!photo) res.sendStatus(404);
      else res.type('png').set('X-Content-Type-Options', 'nosniff').send(photo);
    } catch (error) { next(error); }
  });
  router.delete('/characters/:character/photos/:photo', async (req, res, next) => {
    try { res.sendStatus(await store.removePhoto(req.params.character, req.params.photo) ? 204 : 404); } catch (error) { next(error); }
  });
  return router;
}
