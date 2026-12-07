import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import type { ComicError, ComicJob } from '../../common/protocol/study-comic/index.js';
import { generateComicImage, generateComicStoryboard } from './generate.js';
import { ComicFailure, type createComicSource } from './source.js';
import type { StudyComicOptions } from './router.js';

type Stage = 'script' | 'images';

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
  const controllers = new Map<string, AbortController>();

  function worker(stage: Stage) {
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
          const outcome = await store.jobs.run(stage, async (job, client) => {
            const controller = new AbortController();
            controllers.set(job.id, controller);
            const jobRequest: typeof fetch = (input, init) => request(input, {
              ...init, signal: init?.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal,
            });

            try {
              const [current] = await store.jobs.list([job.id]);
              if (!current || current.phase !== stage || !current.running) return;
              if (stage === 'script') {
                const snapshot = await source.snapshot(job.book);
                if (snapshot.hash !== job.source || snapshot.version !== job.version) throw new ComicFailure('changed');
                const model = await options.resolveScriptModel();
                if (!model || !job.settings) throw new ComicFailure('config');
                const draft = await generateComicStoryboard(jobRequest, model, job.section, snapshot.pages, job.language, job.settings);
                await source.commit(job.book, { version: job.version, hash: job.source }, () => store.jobs.finishScript(client, job, draft));
                images();
              } else {
                const stored = await store.get(job.book);
                const panel = stored?.draft.panels[job.done];
                if (!stored || stored.revision !== job.revision || !panel) throw new ComicFailure('changed');
                if (job.done === 0) {
                  await source.commit(job.book, { version: job.version, hash: job.source }, async () => undefined);
                }
                const model = await options.resolveImageModel();
                if (!model) throw new ComicFailure('config');
                const image = await generateComicImage(jobRequest, model, panel, stored.draft, `${job.source}:${job.revision}:${job.done}`);
                await source.commit(job.book, { version: job.version, hash: job.source }, () => store.jobs.finishImage(client, job, stored.draft, image));
              }
            } catch (error) {
              if (!controller.signal.aborted) await store.jobs.fail(client, job.id, stage, comicErrorCode(error));
            } finally {
              controllers.delete(job.id);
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

  const script = worker('script');
  const images = worker('images');
  script();
  images();
  return {
    wake(job: ComicJob) { if (job.phase === 'script') script(); else images(); },
    cancel(id: string) { controllers.get(id)?.abort(); },
  };
}
