import { Router } from 'express';
import { connection, summary, updateSelection, type createMcpSettings } from '../services/mcpSettings.js';

export function createMcpRouter(store: ReturnType<typeof createMcpSettings>) {
  const router = Router();
  router.get('/', async (_req, res, next) => {
    try { res.json((await store.list()).map(summary)); } catch (error) { next(error); }
  });

  // POST creates a service, PUT reconnects, PATCH changes only local switches.
  router.all('/:id?', async (req, res, next) => {
    try {
      const { id } = req.params;
      if (id ? !['PUT', 'PATCH', 'DELETE'].includes(req.method) : req.method !== 'POST') {
        res.sendStatus(405); return;
      }
      if (!req.is('application/json') || !req.body || typeof req.body !== 'object') { res.sendStatus(400); return; }
      const previous = id ? await store.get(id) : undefined;
      if (id && (!previous || previous.revision !== req.body.revision)) { res.sendStatus(409); return; }
      let updated = null;
      if (req.method === 'PATCH' && previous) {
        updated = updateSelection(previous, req.body);
        if (!updated) { res.sendStatus(400); return; }
      } else if (req.method !== 'DELETE') {
        const endpoint = connection(req.body, previous);
        if (!endpoint) { res.sendStatus(400); return; }
        if (!store.permits(endpoint.url)) { res.sendStatus(403); return; }
        try { updated = await store.discover(endpoint, previous); }
        catch { res.sendStatus(502); return; }
      }
      if (!await store.save(updated, previous)) { res.sendStatus(409); return; }
      res.json(updated ? summary(updated) : null);
    } catch (error) { next(error); }
  });
  return router;
}
