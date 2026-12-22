import { writeEventFrame } from '../services/eventStream.js';
import type { EventEmitter } from 'node:events';
import { Router, type Request, type Response } from 'express';
import type { PdfPageEditEvent } from '../../common/protocol/pdf-page-edit/index.js';
import type { ClipOcrChange, PageOcrChange } from '../../common/protocol/ocr/change.js';
import type { CommentBook } from '../../common/protocol/book-comments/index.js';
import { PAGE_TRANSLATION_CHANGE_EVENT, type TranslationChange } from '../../common/protocol/page-translation/index.js';

export function createEventsRouter(bus: EventEmitter): Router {
  const router = Router();
  const clients = new Set<Response>();

  bus.on('change', (event: string) => {
    for (const client of clients) {
      try {
        writeEventFrame(client, `data: ${event}\n\n`);
      } catch {
        // ignore broken clients
      }
    }
  });
  function sendEvent(name: string, event: PdfPageEditEvent | PageOcrChange | ClipOcrChange | CommentBook | TranslationChange) {
    const message = `event: ${name}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of clients) {
      try { writeEventFrame(client, message); }
      catch { /* The close listener removes disconnected clients. */ }
    }
  }
  bus.on('page-edited', (event: PdfPageEditEvent) => sendEvent('page-edited', event));
  bus.on('page-ocr.changed', (event: PageOcrChange) => sendEvent('page-ocr.changed', event));
  bus.on('clip-ocr.changed', (event: ClipOcrChange) => sendEvent('clip-ocr.changed', event));
  bus.on('bot-session.changed', (event: CommentBook) => sendEvent('bot-session.changed', event));
  bus.on('bot-content.changed', (event: CommentBook & { kind: string }) => sendEvent('bot-content.changed', event));
  bus.on(PAGE_TRANSLATION_CHANGE_EVENT, (event: TranslationChange) => sendEvent(PAGE_TRANSLATION_CHANGE_EVENT, event));

  router.get('/', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    clients.add(res);
    const heartbeat = setInterval(() => {
      try {
        writeEventFrame(res, ': heartbeat\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, 30_000);

    heartbeat.unref();
    res.once('close', () => {
      clients.delete(res);
      clearInterval(heartbeat);
    });
  });

  return router;
}
