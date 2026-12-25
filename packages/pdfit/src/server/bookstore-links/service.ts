import { Router, type Request, type Response } from 'express';
import { isLibraryFolderPath } from '../../common/protocol/library-folder/index.js';
import { parseBookstoreLinkChanges, type BookstoreMatches } from '../../common/protocol/bookstore-links/index.js';
import type { BookstoreLinkStore } from '../../shared/index.js';
import { pdfitBackgroundTasksEnabled } from '../tasks/backgroundTasks.js';
import { INTERACTIVE_TASK_PRIORITY } from '../tasks/taskProtocol.js';
import type { TaskSchedulerPort } from '../tasks/taskScheduler.js';
import type { BookstoreLookup } from './lookup.worker.js';

export function createBookstoreLinksService(store: BookstoreLinkStore, scheduler: TaskSchedulerPort) {
  const type = 'bookstore-links';
  const batchSize = 32;
  const load = async () => (await store.ready(batchSize)).map((filename) => ({
    key: filename, payload: { filename, matches: {} },
  }));
  let refill: Promise<void> | undefined;
  let shouldRefill = false;
  let waitingForCapacity = false;
  function wake() {
    // The backlog belongs to the process that plans. A book the reader opens is submitted on its own.
    if (!pdfitBackgroundTasksEnabled()) return;
    shouldRefill = true;
    refill ??= (async () => {
      while (shouldRefill) {
        shouldRefill = false;
        waitingForCapacity = false;
        for (const task of await load()) {
          if (scheduler.submit(type, task) === 'full') {
            waitingForCapacity = true;
            break;
          }
        }
      }
    })().catch((error) => console.error('[bookstore-links] queue refill failed:', error)).finally(() => {
      refill = undefined;
      if (shouldRefill) wake();
    });
  }

  scheduler.register<BookstoreLookup, BookstoreMatches | null>({
    type,
    script: new URL('./lookup.worker.js', import.meta.url),
    timeoutMs: 20_000,
    preservePending: true,
    plan: load,
    onCapacity() { if (waitingForCapacity) wake(); },
    async prepare({ payload }) {
      return { ...payload, matches: await store.prepare(payload.filename) };
    },
    async onSettled({ key }, outcome) {
      const updates = outcome.ok ? outcome.result : {};
      if (updates !== null) {
        await store.settle(key, updates);
        wake();
      }
    },
  });

  const router = Router();
  router.route('/').get(handleRead).post(handleRead).patch(handleRead);
  async function handleRead(req: Request, res: Response) {
    const { folder, filename } = req.query;
    if (typeof folder !== 'string' || !isLibraryFolderPath(folder)
        || typeof filename !== 'string' || !/^[^/\\\0]+\.pdf$/i.test(filename)) {
      res.status(400).end();
      return;
    }
    const enqueue = req.method === 'POST';
    const changes = req.method === 'PATCH' ? parseBookstoreLinkChanges(req.body) : undefined;
    if (req.method === 'PATCH' && !changes) { res.status(400).end(); return; }
    try {
      const book = { folder, filename };
      const data = changes ? await store.update(book, changes) : await store.read(book, enqueue);
      if (!data) { res.status(404).end(); return; }
      if (enqueue && data.polling) {
        const outcome = scheduler.submit(type, {
          key: filename, payload: { filename, matches: data.matches }, priority: INTERACTIVE_TASK_PRIORITY,
        });
        if (outcome === 'full') wake();
      }
      res.set('Cache-Control', 'no-store').json(data);
    } catch (error) {
      console.error('[bookstore-links] could not read links:', error);
      res.status(500).end();
    }
  }

  return { router, wake };
}
