import { onViewerClose, viewerAiSignal } from '../services/viewerAi.js';
import { Router, raw, type RequestHandler } from 'express';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { STUDY_EDUCATION_PHOTO_BYTES, STUDY_ID } from '../../common/protocol/study-comic/index.js';
import { EDUCATION_LANGUAGES, emptyEducationSet, parseEducationSetName, validSetDraft, type EducationSet, type EpisodeGeneration, type PreparedEpisode, type ResolveComicAiText } from '../../common/protocol/study-comic/education.js';
import { comicAiClient, ComicAiHttpFailure } from './comicAiClient.js';
import { EducationLibraryError } from './educationLibraryStore.js';
import { parseEducationSet, parseEpisode } from './educationLibraryValidation.js';
import { episodeGenerationProgress } from './episodeGenerationProgress.js';
import type { StudyEducationStore } from './educationStore.js';

async function referencePhoto(buffer: Buffer): Promise<string> {
  const image = sharp(buffer, { limitInputPixels: 20_000_000 });
  const { format, hasAlpha } = await image.metadata();
  if (format !== 'png' && format !== 'jpeg' && format !== 'webp') throw new Error('Unsupported photo');
  const resized = image.rotate().resize(768, 768, { fit: 'inside', withoutEnlargement: true });
  const raster = await (hasAlpha ? resized.png() : resized.jpeg({ quality: 88 })).toBuffer();
  return raster.toString('base64');
}

const idValid = (id: unknown): id is string => typeof id === 'string' && STUDY_ID.test(id);
const active = (value: EpisodeGeneration) => value.status === 'queued' || value.status === 'running';
const summary = ({ id, status, requested, count, progress, issue }: EpisodeGeneration): EpisodeGeneration => ({
  id, status, requested, ...(count != null && { count }), ...(progress && { progress }), ...(issue && { issue }),
});

function returnedEpisodes(artifact: unknown): PreparedEpisode[] | undefined {
  const items = (artifact as { episodes?: unknown } | undefined)?.episodes;
  if (!Array.isArray(items)) return undefined;
  const result: PreparedEpisode[] = [];
  const ids = new Set<string>();
  for (const item of items) {
    const draft = parseEpisode(item);
    if (!draft || !idValid(item?.id) || ids.has(item.id)) return undefined;
    ids.add(item.id);
    result.push({ ...draft, id: item.id });
  }
  return result;
}

export function createEducationLibraryRouter(store: StudyEducationStore, token?: string, request?: typeof fetch, resolveText?: ResolveComicAiText) {
  const router = Router();
  const library = store.library;
  const handle = (work: (...args: Parameters<RequestHandler>) => Promise<void>): RequestHandler =>
    async (req, res, next) => {
      try { await work(req, res, next); }
      catch (error) {
        if (error instanceof EducationLibraryError) {
          const { code } = error;
          const status = { invalid: 422, missing: 404, busy: 409, comicai: 503, comicaiConnection: 502, educationLlm: 503 }[code];
          res.status(status).json({ code });
        } else next(error);
      }
    };

  async function remote(url?: string, timeout?: number) {
    const configured = await store.comicAiUrl();
    if (!configured) throw new EducationLibraryError('comicai');
    if (url && configured !== url) throw new EducationLibraryError('comicaiConnection');
    const bounded: typeof fetch | undefined = timeout === undefined ? request : (input, init) => {
      const deadline = AbortSignal.timeout(timeout);
      const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
      return (request ?? fetch)(input, { ...init, signal });
    };
    return { url: configured, api: comicAiClient(configured, token, bounded) };
  }
  async function call<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error) {
      const status = error instanceof ComicAiHttpFailure ? error.status : 502;
      throw new EducationLibraryError(status === 404 ? 'missing' : status === 409 ? 'busy' : status === 422 ? 'invalid' : 'comicaiConnection');
    }
  }
  async function textSelection() {
    const selection = await resolveText?.();
    if (resolveText && !selection) throw new EducationLibraryError('educationLlm');
    return selection ?? undefined;
  }
  for (const name of ['set', 'episode']) {
    router.param(name, (_req, res, next, id) => {
      if (idValid(id)) next();
      else res.sendStatus(400);
    });
  }

  router.get('/sets', handle(async (_req, res) => {
    const url = await store.comicAiUrl();
    if (url) await Promise.allSettled((await library.pendingGenerations()).map(({ id }) => syncGeneration(id, 1500)));
    const sets = await library.list();
    res.json({ sets, comicAiConfigured: Boolean(url) });
  }));
  router.get('/legacy', handle(async (_req, res) => {
    const legacy = await store.get();
    const references: EducationSet['references'] = [];
    for (const person of legacy.characters) {
      for (const id of person.photos) {
        const image = await store.photo(person.id, id);
        if (image) references.push({ profileId: person.id, image: await referencePhoto(image) });
      }
    }
    res.json({
      name: '', settings: { background: legacy.background, characters: legacy.characters.map(({ photos: _photos, ...character }) => character) },
      references,
    } satisfies EducationSet);
  }));
  router.post('/reference', raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: STUDY_EDUCATION_PHOTO_BYTES }),
    handle(async (req, res) => {
      if (!Buffer.isBuffer(req.body)) { res.sendStatus(415); return; }
      try { res.json({ image: await referencePhoto(req.body) }); }
      catch { res.sendStatus(415); }
    }));

  router.post('/sets', handle(async (req, res) => {
    const name = parseEducationSetName(req.body?.name);
    const nameOnly = name && Object.keys(req.body).length === 1;
    const set = nameOnly ? emptyEducationSet(name) : parseEducationSet(req.body);
    if (!set) throw new EducationLibraryError('invalid');
    res.status(201).json(await library.create(set));
  }));
  router.get('/sets/:set', handle(async (req, res) => {
    const job = await library.generation(req.params.set);
    const result = await library.snapshot(req.params.set);
    if (!result) throw new EducationLibraryError('missing');
    res.json({ ...result, generation: job && summary(job) });
  }));
  router.put('/sets/:set', handle(async (req, res) => {
    const set = parseEducationSet(req.body);
    const revision = req.body?.revision;
    if (!set || !idValid(revision)) throw new EducationLibraryError('invalid');
    res.json(await library.update(req.params.set, revision, set));
  }));
  router.patch('/sets/:set', handle(async (req, res) => {
    const name = parseEducationSetName(req.body?.name);
    const revision = req.body?.revision;
    if (!name || !idValid(revision)) throw new EducationLibraryError('invalid');
    res.json(await library.rename(req.params.set, revision, name));
  }));
  router.delete('/sets/:set', handle(async (req, res) => {
    await library.remove(req.params.set);
    res.sendStatus(204);
  }));

  function saveEpisode(update: boolean): RequestHandler {
    return handle(async (req, res) => {
      const draft = parseEpisode(req.body);
      if (!draft) throw new EducationLibraryError('invalid');
      const id = await library.saveEpisode(req.params.set, draft, update ? req.params.episode : undefined);
      res.status(update ? 200 : 201).json({ id });
    });
  }
  router.post('/sets/:set/episodes', saveEpisode(false));
  router.put('/sets/:set/episodes/:episode', saveEpisode(true));
  router.delete('/sets/:set/episodes/:episode', handle(async (req, res) => {
    await library.removeEpisode(req.params.set, req.params.episode);
    res.sendStatus(204);
  }));

  router.post('/sets/:set/generate', handle(async (req, res) => {
    const { count, language, key } = req.body ?? {};
    if (!Number.isSafeInteger(count) || count < 1 || count > 0xffff_ffff || !EDUCATION_LANGUAGES.includes(language) || !idValid(key)) {
      throw new EducationLibraryError('invalid');
    }
    const setId = req.params.set;
    const result = await library.changeGeneration(setId, async (prior, { set, episodes }) => {
      if (prior && active(prior)) return prior;
      if (!validSetDraft(set)) throw new EducationLibraryError('invalid');
      const { url, api } = await remote();
      const pdfitText = await textSelection();
      const usedOutlineIds = episodes.flatMap(episode => episode.outline ? [episode.outline.id] : []);
      const viewer = viewerAiSignal(req);
      viewer?.throwIfAborted();
      const id = await call(() => api.generateEpisodes({
        count, language, library: { set: { ...set, references: [] }, episodes }, pdfitText,
        ...(usedOutlineIds.length > 0 && { usedOutlineIds }),
      }, pdfitText ? createHash('sha256').update(JSON.stringify([key, pdfitText])).digest('hex') : key));
      onViewerClose(viewer, () => api.cancel(id));
      return { id, url, setId, status: 'queued', requested: count, progress: { phase: 'preparing' } };
    });
    res.status(202).json(summary(result));
  }));

  async function syncGeneration(setId: string, timeout?: number) {
    const stored = await library.generation(setId);
    if (!stored || !active(stored)) return stored;
    const { api } = await remote(stored.url, timeout);
    let job;
    try {
      job = await call(() => api.job(stored.id));
      if (job.kind !== 'episode_drafts') throw new EducationLibraryError('missing');
    } catch (error) {
      if (error instanceof EducationLibraryError && error.code === 'missing') {
        return library.finishGeneration(stored, { status: 'failed', issue: { code: 'missingJob' } });
      }
      throw error;
    }
    const update = { status: job.status, ...episodeGenerationProgress(job, stored) };
    if (job.status !== 'succeeded') return library.finishGeneration(stored, update);
    try {
      return await library.finishGeneration(stored, update, returnedEpisodes(job.artifacts.episode_ideas), timeout === undefined);
    } catch (error) {
      if (error instanceof EducationLibraryError) throw error;
      console.error('[study-education] Unable to save generated episodes', error);
      return library.finishGeneration(stored, {
        status: 'failed', progress: { phase: 'saving', completed: update.progress?.completed }, issue: { code: 'saveFailed' },
      });
    }
  }

  router.get('/sets/:set/generation', handle(async (req, res) => {
    const result = await syncGeneration(req.params.set);
    if (!result) throw new EducationLibraryError('missing');
    res.json(summary(result));
  }));
  router.post('/sets/:set/generation/:action', handle(async (req, res) => {
    const { set: setId, action } = req.params;
    if (action !== 'cancel' && action !== 'retry') throw new EducationLibraryError('missing');
    const body = req.body;
    if (!idValid(body?.id)) throw new EducationLibraryError('invalid');
    const result = await library.changeGeneration(setId, async stored => {
      if (!stored || stored.id !== body.id) throw new EducationLibraryError('missing');
      if (action === 'cancel' && (!active(stored) || stored.progress?.phase === 'saving')) return stored;
      if (action === 'retry' && stored.status !== 'failed' && stored.status !== 'cancelled') throw new EducationLibraryError('busy');
      if (action === 'retry' && (stored.issue?.code === 'saveFailed' || stored.issue?.code === 'invalidResults')) {
        return { ...stored, status: 'running', issue: null };
      }
      const { api } = await remote(stored.url);
      if (action === 'cancel') {
        const job = await call(() => api.cancel(stored.id));
        // A job which won the race with cancellation is imported by the next poll.
        const details = episodeGenerationProgress(job, stored);
        return { ...stored, ...details, status: job.status === 'succeeded' ? 'running' : job.status };
      }
      const pdfitText = await textSelection();
      const key = createHash('sha256').update(stored.id + ':episode_drafts' + (pdfitText ? JSON.stringify(pdfitText) : '')).digest('hex');
      const viewer = viewerAiSignal(req);
      viewer?.throwIfAborted();
      const id = await call(() => api.retry(stored.id, { pdfitText }, key));
      onViewerClose(viewer, () => api.cancel(id));
      return { ...stored, id, status: 'queued', count: undefined, progress: { phase: 'preparing' }, issue: null };
    });
    res.status(action === 'retry' ? 202 : 200).json(summary(result));
  }));
  return router;
}
