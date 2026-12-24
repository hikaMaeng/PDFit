import { Router } from 'express';
import { openEventStream } from '../../services/eventStream.js';
import { parseBookBotBook } from '../../../common/protocol/book-bot/index.js';
import { isRoboId, parseRoboInput, ROBO_BATCH, ROBO_MESSAGES, ROBO_REDRAFT, type RoboHistory, type RoboMessage } from '../../../common/protocol/book-bot/robo.js';
import { generateRoboIdea, type RoboOptions } from './idea.js';

export function createRoboRouter(options: RoboOptions): Router {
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
  return router;
}

export function registerRobo(router: Router, options: RoboOptions) {
  const store = options.store.robo;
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
    result: Promise<RoboMessage | null>;
  }>();
  router.post(ROBO_MESSAGES, async (req, res) => {
    const book = parseBookBotBook(req.query);
    if (res.destroyed) return;
    const input = parseRoboInput(req.body);
    if (!book || book.driveFileId || !input) { res.sendStatus(400); return; }
    const key = JSON.stringify([book.folder, book.filename, input.page, input.language]);
    let pending = running.get(key);
    if (!pending) {
      const controller = new AbortController();
      const result = generateRoboIdea(options, book, input, controller.signal).finally(() => {
        // A quick restore may already have started a new generation for this page.
        if (running.get(key)?.controller === controller) running.delete(key);
      });
      pending = { controller, readers: 0, result };
      running.set(key, pending);
    }
    const job = pending;
    job.readers++;
    const disconnect = () => {
      if (--job.readers || running.get(key) !== job) return;
      running.delete(key);
      job.controller.abort();
      console.info('[book-bot] Robo generation cancelled: last reader disconnected');
    };
    res.once('close', disconnect);
    const stream = req.accepts(['json', 'text/event-stream']) === 'text/event-stream'
      ? openEventStream<RoboMessage | typeof ROBO_REDRAFT>(res, 'text/event-stream') : null;
    try {
      const message = await job.result ?? ROBO_REDRAFT;
      if (stream) stream.write(message);
      else if (!res.destroyed) res.json(message);
    } catch (error) {
      if (job.controller.signal.aborted) return;
      console.warn('[book-bot] Robo generation unavailable:', error instanceof Error ? error.name : 'unknown');
      if (!stream && !res.destroyed) res.status(503).end();
    } finally {
      res.off('close', disconnect);
      stream?.close();
    }
  });
}
