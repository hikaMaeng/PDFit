import { viewerAiSignal } from '../../services/viewerAi.js';
import { Router } from 'express';
import { openEventStream } from '../../services/eventStream.js';
import { parseBookBotBook } from '../../../common/protocol/book-bot/index.js';
import { isRoboId, parseRoboInput, ROBO_BATCH, ROBO_MESSAGES, ROBO_REDRAFT, type RoboHistory, type RoboMessage } from '../../../common/protocol/book-bot/robo.js';
import {
  parseRoboEvents, parseRoboGuideInput, parseRoboReflectRequest, ROBO_CARD, ROBO_EVENTS, ROBO_REFLECT, type RoboCard,
} from '../../../common/protocol/book-bot/roboFeedback.js';
import type { BookBotBook } from '../../../common/protocol/book-bot/index.js';
import { generateRoboIdea, type RoboOptions } from './idea.js';
import { quizPlan } from './quizPlan.js';
import { createRoboReflection, type RoboReflection, type RoboServerOptions } from './reflection.js';

/** Quizzes and bubbles read for the card: the same window the writer replays in idea.ts. */
const CARD_TRIALS = 60;
const CARD_RECENT = 32;

export function createRoboRouter(options: RoboServerOptions, reflection = createRoboReflection(options)): Router {
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (origin) {
      const valid = URL.canParse(origin) && new URL(origin).host === req.get('host');
      if (!valid) { res.status(403).end(); return; }
    }
    next();
  });
  registerRobo(router, options);
  registerRoboFeedback(router, options, reflection);
  return router;
}

export function registerRobo(router: Router, options: RoboOptions) {
  const store = options.store.robo;
  // One bounded set per workspace, shared by tabs including older readers.
  const failed = new Set<string>();
  router.get(ROBO_MESSAGES, async (req, res, next) => {
    const book = parseBookBotBook(req.query);
    const { before } = req.query;
    if (!book || book.driveFileId || (before !== undefined && !isRoboId(before))) { res.sendStatus(400); return; }
    try {
      const rows = await store.latest(book, ROBO_BATCH + 1, before);
      res.json({ messages: rows.slice(0, ROBO_BATCH).reverse(), more: rows.length > ROBO_BATCH } satisfies RoboHistory);
    } catch (error) { next(error); }
  });

  // Two views of the same page in this workspace can share the pending generation.
  const running = new Map<string, {
    controller: AbortController;
    readers: number;
    progress: { started: boolean; listeners: Set<() => void> };
    result: Promise<RoboMessage | null>;
  }>();
  router.post(ROBO_MESSAGES, async (req, res) => {
    const book = parseBookBotBook(req.query);
    if (res.destroyed) return;
    const viewer = viewerAiSignal(req);
    if (viewer?.aborted) { res.end(); return; }
    const input = parseRoboInput(req.body);
    if (!book || book.driveFileId || !input) { res.sendStatus(400); return; }
    const key = JSON.stringify([book.folder, book.filename, input]);
    let pending = running.get(key);
    if (!pending) {
      const controller = new AbortController();
      const progress = { started: false, listeners: new Set<() => void>() };
      const result = generateRoboIdea(options, book, input, controller.signal, {
        failed, manual: req.get('X-PDFit-Robo-Retry') === 'manual',
        started() {
          progress.started = true;
          for (const notify of progress.listeners) notify();
          progress.listeners.clear();
        },
      }).finally(() => {
        // A quick restore may already have started a new generation for this page.
        if (running.get(key)?.controller === controller) running.delete(key);
      });
      pending = { controller, readers: 0, result, progress };
      running.set(key, pending);
    }
    const job = pending;
    job.readers++;
    let disconnected = false;
    const disconnect = () => {
      if (disconnected) return;
      disconnected = true;
      job.progress.listeners.delete(notify);
      if (--job.readers || running.get(key) !== job) return;
      running.delete(key);
      job.controller.abort();
      console.info('[book-bot] Robo generation cancelled: last reader disconnected');
    };
    const stream = req.accepts(['json', 'text/event-stream']) === 'text/event-stream'
      ? openEventStream<RoboMessage | typeof ROBO_REDRAFT | { running: true }>(res, 'text/event-stream') : null;
    const notify = () => stream?.write({ running: true });
    if (stream && req.get('X-PDFit-Robo-Progress') === '1') {
      if (job.progress.started) notify();
      else job.progress.listeners.add(notify);
    }
    res.once('close', disconnect);
    const leave = () => {
      disconnect();
      if (!res.destroyed && !res.writableEnded) res.end();
    };
    viewer?.addEventListener('abort', leave, { once: true });
    try {
      const message = await job.result ?? { ...ROBO_REDRAFT, idle: true };
      if (disconnected) return;
      if (stream) stream.write(message);
      else if (!res.destroyed) res.json(message);
    } catch (error) {
      if (disconnected || job.controller.signal.aborted) return;
      console.warn('[book-bot] Robo generation unavailable:', error instanceof Error ? error.name : 'unknown');
      if (!stream && !res.destroyed) res.status(503).end();
    } finally {
      job.progress.listeners.delete(notify);
      res.off('close', disconnect);
      viewer?.removeEventListener('abort', leave);
      stream?.close();
    }
  });
}

/** Reader reactions and the reader card. See docs/14-reader-signal-plan.md. */
export function registerRoboFeedback(router: Router, options: RoboServerOptions, reflection: RoboReflection) {
  const localBook = (query: unknown): BookBotBook | null => {
    const book = parseBookBotBook(query);
    return book && !book.driveFileId ? book : null;
  };
  async function card(book: BookBotBook): Promise<RoboCard> {
    const feedback = options.store.feedback;
    const [guides, status, trials, recent] = await Promise.all([
      feedback.guides(book), feedback.status(), feedback.quizTrials(book, CARD_TRIALS), options.store.robo.recent(book, CARD_RECENT),
    ]);
    const plan = quizPlan(trials, recent);
    return { guides, quiz: { level: plan.level, form: plan.form, retry: plan.retry !== null },
      pending: status.pending, reflecting: status.reflecting || reflection.active(), reflectedAt: status.reflectedAt };
  }

  router.post(ROBO_EVENTS, async (req, res, next) => {
    const book = localBook(req.query);
    const input = parseRoboEvents(req.body);
    if (!book || !input) { res.sendStatus(400); return; }
    try {
      await options.store.feedback.record(book, input.events);
      res.sendStatus(204);
      // The reflection never delays this response.
      if (req.get('X-PDFit-Robo-Inactive') !== '1') reflection.notify(book, input.language, viewerAiSignal(req));
    } catch (error) { next(error); }
  });

  router.get(ROBO_CARD, async (req, res, next) => {
    const book = localBook(req.query);
    if (!book) { res.sendStatus(400); return; }
    try { res.json(await card(book)); } catch (error) { next(error); }
  });

  router.post(ROBO_CARD, async (req, res, next) => {
    const book = localBook(req.query);
    const input = parseRoboGuideInput(req.body);
    if (!book || !input) { res.sendStatus(400); return; }
    try {
      await options.store.feedback.addGuide(book, input);
      res.json(await card(book));
    } catch (error) {
      // The scope holds only the reader's own lines and has no room: one of them has to go first.
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ROBO_GUIDE_LIMIT') res.sendStatus(409);
      else next(error);
    }
  });

  router.patch(ROBO_CARD + '/:id', async (req, res, next) => {
    const book = localBook(req.query);
    // The scope of a line does not change, so only `do` and `when` are read.
    const input = parseRoboGuideInput({ do: req.body?.do, when: req.body?.when, scope: 'book' });
    if (!book || !input || !isRoboId(req.params.id)) { res.sendStatus(400); return; }
    try {
      if (!await options.store.feedback.updateGuide(req.params.id, input)) { res.sendStatus(404); return; }
      res.json(await card(book));
    } catch (error) { next(error); }
  });

  router.delete(ROBO_CARD + '/:id', async (req, res, next) => {
    const book = localBook(req.query);
    if (!book || !isRoboId(req.params.id)) { res.sendStatus(400); return; }
    try {
      if (!await options.store.feedback.removeGuide(req.params.id)) { res.sendStatus(404); return; }
      res.json(await card(book));
    } catch (error) { next(error); }
  });

  router.post(ROBO_REFLECT, async (req, res, next) => {
    const book = localBook(req.query);
    const input = parseRoboReflectRequest(req.body);
    if (!book || !input) { res.sendStatus(400); return; }
    try {
      await reflection.reflectNow(book, input.language, viewerAiSignal(req));
    } catch (error) {
      console.warn('[book-bot] Robo reflection unavailable:', error instanceof Error ? error.name : 'unknown');
      res.sendStatus(503);
      return;
    }
    try { res.json(await card(book)); } catch (error) { next(error); }
  });
}
