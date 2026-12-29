import { Router, type Request } from 'express';
import { ROBO_REACTIONS, VIEWER_AI_CLOSE, VIEWER_AI_HEADER, viewerAiRequest } from '../../common/protocol/viewerAi.js';

const requests = new WeakMap<Request, AbortSignal>();
export function viewerAiSignal(req: Request) {
  return requests.get(req);
}

export function viewerRequestSignal(req: Request, connection: AbortSignal) {
  const viewer = viewerAiSignal(req);
  return viewer ? AbortSignal.any([connection, viewer]) : connection;
}

export function onViewerClose(signal: AbortSignal | undefined, cancel: () => Promise<unknown>) {
  const stop = () => { void cancel().catch(() => console.warn('[viewer] Could not cancel background generation')); };
  if (signal?.aborted) stop();
  else signal?.addEventListener('abort', stop, { once: true });
  return () => signal?.removeEventListener('abort', stop);
}

// Mounted inside one account router. A close can overtake an upload or a queued request.
// Retain the closed ID briefly, and age out abandoned sessions whose tab crashed.
export function createViewerAiRouter() {
  const router = Router();
  const viewers = new Map<string, { controller: AbortController; expires: number }>();
  router.use((req, res, next) => {
    const id = req.get(VIEWER_AI_HEADER);
    const closing = req.method === 'POST' && req.path === VIEWER_AI_CLOSE;
    if (!closing && (!id || !viewerAiRequest(req.method, req.path))) return next();
    if (!id || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) { res.sendStatus(400); return; }
    const now = Date.now();
    for (const [key, viewer] of viewers) if (viewer.expires <= now) viewers.delete(key);
    let viewer = viewers.get(id);
    if (!viewer) {
      if (viewers.size >= 4096) { res.sendStatus(429); return; }
      viewer = { controller: new AbortController(), expires: 0 };
      viewers.set(id, viewer);
    }
    if (closing) {
      viewer.expires = now + 120_000;
      viewer.controller.abort();
      res.status(204).end();
      return;
    }
    const { signal } = viewer.controller;
    if (!signal.aborted) viewer.expires = now + 24 * 60 * 60_000;
    else if (req.path !== ROBO_REACTIONS) { res.sendStatus(409); return; }
    requests.set(req, signal);
    next();
  });
  return router;
}
