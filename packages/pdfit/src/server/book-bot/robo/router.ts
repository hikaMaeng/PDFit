import type { Router } from 'express';
import { openEventStream } from '../../services/eventStream.js';
import { AiModelRequestError } from '../../services/aiModelRequest.js';
import { parseBookBotBook } from '../../../common/protocol/book-bot/index.js';
import { isRoboId, parseRoboInput, ROBO_BATCH, ROBO_MESSAGES, type RoboHistory, type RoboMessage } from '../../../common/protocol/book-bot/robo.js';
import type { BookBotOptions } from '../router.js';
import { generateRoboIdea } from './idea.js';

export function registerRobo(router: Router, options: BookBotOptions) {
  const store = options.store.robo;
  if (!store) return;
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
  const running = new Map<string, Promise<RoboMessage>>();
  router.post(ROBO_MESSAGES, async (req, res) => {
    const book = parseBookBotBook(req.query);
    const input = parseRoboInput(req.body);
    if (!book || book.driveFileId || !input) { res.sendStatus(400); return; }
    const key = JSON.stringify([book.folder, book.filename, input.page, input.language]);
    let pending = running.get(key);
    if (!pending) {
      pending = generateRoboIdea(options, book, input).finally(() => running.delete(key));
      running.set(key, pending);
    }
    const stream = req.accepts(['json', 'text/event-stream']) === 'text/event-stream'
      ? openEventStream<RoboMessage>(res, 'text/event-stream') : null;
    try {
      const message = await pending;
      if (stream) stream.write(message);
      else if (!res.destroyed) res.json(message satisfies RoboMessage);
    } catch (error) {
      // Keep the bubble quiet and leave book contents, paths and model output out of diagnostics.
      const reason = error instanceof AiModelRequestError ? error.failureKind
        : error instanceof SyntaxError ? 'invalid-draft'
        : error instanceof Error && error.message === 'Reading ideas did not pass review' ? 'review'
        : error instanceof Error && error.message === 'No distinct reading idea' ? 'candidates' : 'unavailable';
      console.debug('[book-bot] robo deferred:', reason);
      if (!stream && !res.destroyed) res.status(503).end();
    } finally { stream?.close(); }
  });
}
