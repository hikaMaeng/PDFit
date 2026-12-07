import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { AiModelRequestError } from '../services/aiModelRequest.js';
import type { ComicError, ComicJob } from '../../common/protocol/study-comic/index.js';
import { generateComicImage } from './generate.js';
import { reviewComicArt, selectComicArt } from './artReview.js';
import { composeComicLettering } from './composedLettering.js';
import { createReferenceDescriptions, panelReferences } from './references.js';
import { prepareComicLettering, type LetteredArt } from './balloons.js';
import { SAVED_COMIC_DRAFT_VERSION, type ComicQueue } from './jobs.js';
import { generateComicStage } from './pipeline.js';
import { ComicFailure, type createComicSource } from './source.js';
import type { StudyComicOptions } from './router.js';

export function comicErrorCode(error: unknown): ComicError {
  if (error instanceof ComicFailure) return error.code;
  if (error instanceof PdfPageEditError) return 'changed';
  console.warn('[study-comic] Operation failed:', error instanceof Error ? error.name : 'Error');
  return 'failed';
}

export const comicJobActive = (job?: ComicJob | null) => job?.phase === 'script' || job?.phase === 'images';

export function createStudyComicWorkers(options: StudyComicOptions, source: ReturnType<typeof createComicSource>) {
  const { store } = options;
  const request = options.request ?? fetch;
  const describeReferences = createReferenceDescriptions();
  const controllers = new Map<string, AbortController>();

  function worker(queue: ComicQueue, slot: number) {
    let active = false;
    let requested = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    function wake() {
      requested = true;
      if (active) return;
      clearTimeout(retry);
      active = true;
      void drain();
    }

    async function drain() {
      try {
        while (requested) {
          requested = false;
          const outcome = await store.jobs.run(queue, slot, async (task, client) => {
            const key = `${task.id}:${task.slot}`;
            const controller = new AbortController();
            controllers.set(key, controller);
            const jobRequest: typeof fetch = (input, init) => request(input, {
              ...init, signal: init?.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal,
            });

            try {
              if (!await store.jobs.isRunning(task)) return;
              const expected = { version: task.version, hash: task.source };
              if (task.stage !== 'image' && task.stage !== 'lettering') {
                const model = await options.resolveScriptModel();
                if (!model || !task.settings) throw new ComicFailure('config');
                const stage = task.stage;
                const artifacts = await store.jobs.artifacts(task.jobId);
                const context = stage === 'summary' ? await source.commit(task.book, expected,
                  async (pages) => source.context(task.book, pages)) : undefined;
                const output = await generateComicStage(jobRequest, model, stage, task.section, task.language, task.settings, artifacts, context);
                controller.signal.throwIfAborted();
                await source.commit(task.book, expected, () => store.jobs.finishLlm(client, task, stage, output));
                if (stage === 'storyboard') images();
              } else {
                const stored = await store.get(task.book);
                const panel = stored?.draft.panels[task.page - 1];
                if (!stored || stored.revision !== task.revision || stored.source !== task.source || !panel) throw new ComicFailure('changed');
                const frozenDraft = task.version === SAVED_COMIC_DRAFT_VERSION;
                if (!frozenDraft) await source.commit(task.book, expected, async () => undefined);
                const commit = (finish: () => Promise<void>) => frozenDraft ? finish() : source.commit(task.book, expected, finish);
                if (task.stage === 'image') {
                  const model = await options.resolveImageModel();
                  if (!model) throw new ComicFailure('config');
                  const vision = await options.resolveVisionModel();
                  if (!vision) throw new ComicFailure('config');
                  const prior = await store.jobs.artCandidate(client, task);
                  const draw = async (correction?: string) => {
                    const refs = await panelReferences(task.settings, panel, stored.draft, options.education);
                    const descriptions = refs.length && !model.editModel ? await describeReferences(jobRequest, vision, refs, controller.signal) : [];
                    return generateComicImage(jobRequest, model, panel, stored.draft,
                      `${task.id}:${task.attempt}:${correction ? 'repair' : 'original'}`, controller.signal, refs, descriptions, correction);
                  };
                  const image = await selectComicArt(prior, draw,
                    (image) => reviewComicArt(jobRequest, vision, panel, image, controller.signal, stored.draft.characters),
                    (candidate) => store.jobs.saveArtCandidate(client, task, candidate), controller.signal);
                  controller.signal.throwIfAborted();
                  await commit(() => store.jobs.finishImage(client, task, image));
                  script();
                } else {
                  const input = await store.jobs.imageForLettering(client, task.jobId, task.page);
                  if (!input?.image) throw new ComicFailure('image');
                  const vision = !input.composed && panel.dialogue.length ? await options.resolveVisionModel() : null;
                  let art: LetteredArt | undefined;
                  if (vision) {
                    try {
                      art = await prepareComicLettering(jobRequest, vision, input.image, panel, stored.draft.characters, controller.signal);
                    } catch (error) {
                      controller.signal.throwIfAborted();
                      if (!(error instanceof ComicFailure) || !['balloons', 'balloonVision'].includes(error.code)) throw error;
                    }
                  }
                  if (!art) art = { ...await composeComicLettering(input.image, panel, stored.draft.characters, input.speakers ?? {}), composed: true };
                  const lettering = art;
                  controller.signal.throwIfAborted();
                  await commit(() => store.jobs.finishLettering(client, task, stored.draft, lettering));
                }
              }
            } catch (error) {
              if (!controller.signal.aborted) {
                const code = comicErrorCode(error);
                if (error instanceof ComicFailure && code === 'script') {
                  const { cause } = error;
                  const failure = cause instanceof AiModelRequestError
                    ? { reason: cause.code ?? cause.failureKind, backend: cause.backend, status: cause.httpStatus }
                    : { reason: cause instanceof SyntaxError ? 'INVALID_JSON' :
                      cause instanceof DOMException && cause.name === 'TimeoutError' ? 'TIMEOUT' :
                      cause ? 'MODEL_REQUEST_FAILED' : 'INVALID_STAGE_OUTPUT' };
                  console.warn('[study-comic] LLM stage failed', { task: task.id, stage: task.stage, ...failure });
                }
                await store.jobs.fail(client, task, code);
              }
            } finally {
              controllers.delete(key);
            }
          });
          if (outcome === 'worked') requested = true;
          else if (outcome === 'busy') { scheduleRetry(); break; }
        }
      } catch (error) {
        comicErrorCode(error);
        scheduleRetry();
      } finally {
        active = false;
      }
    }

    function scheduleRetry() { retry = setTimeout(wake, 1500).unref(); }
    return wake;
  }

  const script = worker('llm', 1);
  const drawFirst = worker('image', 2);
  const drawSecond = worker('image', 3);
  function images() { drawFirst(); drawSecond(); }
  script();
  images();
  return {
    wake(job: ComicJob) { script(); if (job.phase === 'images') images(); },
    cancel(tasks: Array<{ id: string; slot: number | null }>) {
      for (const { id, slot } of tasks) controllers.get(`${id}:${slot}`)?.abort();
    },
  };
}
