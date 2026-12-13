import { Router } from 'express';
import type { Pool } from 'pg';
import type { StudyBatch } from '../../common/protocol/study-comic/index.js';
import type { MetadataStore } from '../../shared/index.js';
import type { OcrService } from '../ocr/ocrService.js';
import type { TaskSchedulerPort } from '../tasks/taskScheduler.js';
import { localStudyRequest } from './educationRouter.js';
import { createBatchComics } from './batchComics.js';
import { createBatchPrepare } from './batchPrepare.js';
import { advance, BatchConflict, controlBatch, retryBatchSection, settleBatch, startBatch } from './batchState.js';
import { batchStorage, onStudyBatchHandoff } from './batchStorage.js';
import type { Input, Lane, Selection } from './batch.worker.js';
import type { StudyComicOptions } from './router.js';
import type { createComicSource } from './source.js';

export async function submitStudyBatch(db: Pool, metadata: Pick<MetadataStore, 'listBooksByTag'>,
  available: Awaited<ReturnType<StudyComicOptions['education']['library']['list']>>, input: Record<string, unknown>) {
  const fresh = input.action === 'start' ? await startBatch(input, available, metadata) : undefined;
  return batchStorage(db).update(current => {
    if (fresh) {
      if (current && current.status !== 'done' && current.status !== 'attention') throw new BatchConflict();
      return fresh;
    }
    if (!current || input.id !== current.id) throw new BatchConflict();
    if (input.action === 'retrySection') retryBatchSection(current, input);
    else controlBatch(current, input.action);
    return current;
  });
}

// A reader can queue a different failed section while the worker awaits ComicAI.
// Keep the newer queue and commit only the result the worker actually calculated.
export function mergeBatchResult(current: StudyBatch, pick: NonNullable<Selection>,
  before: string, result: StudyBatch['books'][number]) {
  const latest = current.books[pick.book];
  if (current.id !== pick.id || !latest) throw new BatchConflict();
  if (JSON.stringify(latest) === before) {
    current.books[pick.book] = result;
  } else {
    const previous: typeof latest = JSON.parse(before);
    const index = pick.section;
    const updated = index === undefined ? undefined : result.sections?.[index];
    if (index === undefined || !updated || previous.stage !== 'comic' || latest.stage !== 'comic' ||
      latest.folder !== previous.folder || latest.filename !== previous.filename ||
      !latest.sections || !previous.sections || latest.sections.length !== previous.sections.length ||
      updated.key !== latest.sections[index]?.key ||
      JSON.stringify(previous.sections[index]) !== JSON.stringify(latest.sections[index])) throw new BatchConflict();
    latest.sections[index] = updated;
    if (latest.sections.every(item => item.state === 'done' || item.state === 'failed')) {
      latest.stage = latest.sections.some(item => item.state === 'failed') ? 'failed' : 'done';
    }
  }
  settleBatch(current);
  return current;
}

export function createStudyBatchRouter(options: StudyComicOptions, source: ReturnType<typeof createComicSource>,
  ocr: OcrService, metadata: MetadataStore, scheduler: TaskSchedulerPort) {
  const storage = batchStorage(options.store.batchPool);
  const track = (batch: StudyBatch | null) => options.onBatchActivity?.(batch?.status === 'running');
  const deps = {
    prepare: createBatchPrepare(ocr, metadata), comics: createBatchComics(options, source, ocr, metadata),
    async inspect(folder: string, filename: string) {
      const { pages, blankPages } = await ocr.listScanPages(folder, filename);
      if (!pages.length && !blankPages.length) return { done: 0 };
      const total = await ocr.pdfPageCount(folder, filename);
      const done = new Set([...pages, ...blankPages].filter(n => Number.isInteger(n) && n >= 0 && n < total)).size;
      return { done, total };
    },
  };
  const router = Router();
  router.use(localStudyRequest);
  const sets = () => options.education.library.list();
  const task = (lane: Lane) => ({ key: 'next', payload: { lane, batch: null }, priority: 1 });
  const type = (lane: Lane) => 'study-batch-' + lane;
  const needs = (batch: StudyBatch | null, lane: Lane) => batch?.status === 'running' &&
    batch.books.some(b => lane === 'prepare' ? b.stage === 'ocr' || b.stage === 'outline' : b.stage === 'comic');
  const lanes: Lane[] = ['prepare', 'comic'];
  const blocked = new Set<Lane>();
  function wake(lane: Lane) {
    const outcome = scheduler.submit(type(lane), task(lane));
    if (outcome === 'full') blocked.add(lane);
    else blocked.delete(lane);
    return outcome;
  }
  let handoffWhileRunning = false;

  for (const lane of lanes) {
    let delay = 0;
    scheduler.register<Input, Selection>({
      type: type(lane), script: new URL('./batch.worker.js', import.meta.url), preservePending: true,
      async plan() { const batch = await storage.get(); track(batch); return needs(batch, lane) ? [task(lane)] : []; },
      onCapacity() { if (blocked.has(lane)) wake(lane); },
      async prepare() { return { lane, batch: await storage.get() }; },
      continuation() {
        if (lane === 'comic' && handoffWhileRunning) {
          handoffWhileRunning = false;
          return { task: task(lane), afterMs: 100 };
        }
        return delay > 0 ? { task: task(lane), afterMs: delay } : undefined;
      },
      async onSettled(_task, outcome) {
        delay = 60_000;
        if (!outcome.ok) return;
        const pick = outcome.result;
        const snapshot = await storage.get();
        if (!pick || !snapshot || snapshot.status !== 'running' || pick.id !== snapshot.id) {
          delay = needs(snapshot, lane) ? 1200 : 0;
          return;
        }
        const book = snapshot.books[pick.book];
        if (options.batchDiskReady && !await options.batchDiskReady()) {
          const stopped = await storage.update(current => {
            if (!current || current.id !== snapshot.id) throw new BatchConflict();
            if (current.status === 'running') {
              current.status = 'paused';
              current.pauseReason = 'storage';
            }
            return current;
          });
          track(stopped);
          delay = 0;
          console.warn('[study-batch] Paused admission due to low disk space.');
          return;
        }
        const hasComic = needs(snapshot, 'comic');
        const before = JSON.stringify(book);
        const start = Date.now();
        const next = await advance(snapshot, pick, deps);
        const changed = before !== JSON.stringify(book);
        if (!changed) {
          delay = next;
          return;
        }
        const saved = await storage.update(current => {
          if (!current) throw new BatchConflict();
          return mergeBatchResult(current, pick, before, book);
        });
        delay = needs(saved, lane) ? next : 0;
        track(saved);
        const section = pick.section === undefined ? undefined : book.sections?.[pick.section];
        console.info('[study-batch]', JSON.stringify({ id: saved.id, lane, book: pick.book + 1, stage: book.stage,
          scanned: book.done, total: book.total, key: section?.key, job: section?.jobId, state: section?.state,
          detail: section?.detail ?? book.detail, retry: section?.retry, checkMs: Date.now() - start,
          ageMs: Date.now() - (section?.startedAt ?? book.startedAt ?? start) }));
        if (lane === 'prepare' && !hasComic && needs(saved, 'comic')) wake('comic');
      },
    });
  }
  onStudyBatchHandoff(options.store.batchPool, () => {
    if (wake('comic') === 'running') handoffWhileRunning = true;
  });
  // Workspaces can be mounted after the scheduler's hourly plan has already run.
  void storage.get().then(batch => {
    track(batch);
    for (const lane of lanes) if (needs(batch, lane)) wake(lane);
  }).catch(() => console.warn('[study-batch] Queue recovery deferred to the next plan.'));

  router.get('/', async (_req, res, next) => {
    try { res.json({ sets: await sets(), batch: await storage.get() }); }
    catch (error) { next(error); }
  });
  router.post('/', async (req, res, next) => {
    try {
      if (!req.is('application/json')) { res.sendStatus(415); return; }
      const input = req.body ?? {};
      const available = await sets();
      const batch = await submitStudyBatch(options.store.batchPool, metadata, available, input);
      track(batch);
      for (const lane of lanes) if (needs(batch, lane)) wake(lane);
      res.status(202).json({ sets: available, batch });
    } catch (error) {
      if (error instanceof BatchConflict) { res.sendStatus(409); return; }
      next(error);
    }
  });
  return router;
}
