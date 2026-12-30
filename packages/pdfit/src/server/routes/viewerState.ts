import { Router, type Request, type Response } from 'express';
import { isFavoriteColor } from '../../common/protocol/favoritePages.js';
import { sendPageRevisionError } from '../pdf-page-edit/metadata.js';
import { sanitizeName } from '../services/filesystem.js';
import { resolveMetadataStore, type MetadataStoreResolver } from './metadataStoreResolver.js';

const DRIVE_FILE_ID = /^[A-Za-z0-9_-]{1,256}$/;

function driveFileId(req: Request): string | undefined {
  const value = typeof req.query.driveFileId === 'string' ? req.query.driveFileId : undefined;
  if (value && !DRIVE_FILE_ID.test(value)) throw new Error('Invalid Drive file ID.');
  return value;
}

export function createViewerStateRouter(metadataStoreResolver: MetadataStoreResolver): Router {
  const router = Router();

  router.get('/:folder/:filename', async (req: Request, res: Response) => {
    try {
      const metadataStore = await resolveMetadataStore(metadataStoreResolver, req);
      const folder = req.params.folder;
      const filename = sanitizeName(req.params.filename);
      res.json(await metadataStore.getViewerState(folder, filename, driveFileId(req)));
    } catch (error) {
      if (!sendPageRevisionError(res, error)) res.status(500).json({ error: String(error) });
    }
  });

  router.get('/:folder/:filename/favorite-pages', async (req, res) => {
    try {
      const store = await resolveMetadataStore(metadataStoreResolver, req);
      const state = await store.getFavoritePages(req.params.folder, sanitizeName(req.params.filename));
      // Older viewers expect a plain array of page numbers.
      res.json(req.query.colors === '1' ? state : state.pages);
    } catch (error) {
      if (!sendPageRevisionError(res, error)) res.status(500).json({ error: String(error) });
    }
  });

  router.put('/:folder/:filename/favorite-pages', async (req, res) => {
    const { page, favorite, color } = req.body ?? {};
    if (!Number.isInteger(page) || page < 1 || page > 2147483647 || typeof favorite !== 'boolean' ||
      (color !== undefined && !isFavoriteColor(color))) {
      res.status(400).json({ error: 'Invalid favorite page.' });
      return;
    }
    try {
      const store = await resolveMetadataStore(metadataStoreResolver, req);
      const state = await store.setFavoritePage(req.params.folder, sanitizeName(req.params.filename), page, favorite, color);
      res.json(req.query.colors === '1' ? state : state.pages);
    } catch (error) {
      if (!sendPageRevisionError(res, error)) res.status(500).json({ error: String(error) });
    }
  });

  router.put('/:folder/:filename/indicators', async (req, res) => {
    const visible = req.body?.visible;
    if (typeof visible !== 'boolean') {
      res.status(400).json({ error: 'Invalid indicator visibility.' });
      return;
    }
    try {
      const store = await resolveMetadataStore(metadataStoreResolver, req);
      await store.setShowIndicators(req.params.folder, sanitizeName(req.params.filename), visible, driveFileId(req));
      res.sendStatus(204);
    } catch (error) {
      if (!sendPageRevisionError(res, error)) res.status(500).json({ error: String(error) });
    }
  });

  router.put('/:folder/:filename/robo', async (req: Request, res: Response) => {
    const minimized = req.body?.minimized;
    if (typeof minimized !== 'boolean') {
      res.status(400).json({ error: 'Invalid Robo state.' });
      return;
    }
    try {
      const store = await resolveMetadataStore(metadataStoreResolver, req);
      await store.setRoboMinimized(req.params.folder, sanitizeName(req.params.filename), minimized, driveFileId(req));
      res.json({ ok: true });
    } catch (error) {
      if (!sendPageRevisionError(res, error)) res.status(500).json({ error: String(error) });
    }
  });

  router.put('/:folder/:filename', async (req: Request, res: Response) => {
    const { page, scale, fitMode, viewMode, inverted, scrollTop } = req.body as {
      page?: number;
      scale?: number;
      fitMode?: string;
      viewMode?: string;
      inverted?: boolean;
      scrollTop?: number;
    };

    if (typeof page !== 'number' || page < 1) {
      res.status(400).json({ error: 'Invalid page.' });
      return;
    }
    if (typeof scale !== 'number' || scale <= 0) {
      res.status(400).json({ error: 'Invalid scale.' });
      return;
    }
    if (!fitMode || !viewMode) {
      res.status(400).json({ error: 'Invalid view mode.' });
      return;
    }

    try {
      const metadataStore = await resolveMetadataStore(metadataStoreResolver, req);
      const folder = req.params.folder;
      const filename = sanitizeName(req.params.filename);
      await metadataStore.setViewerState(folder, filename, {
        page,
        scale,
        fitMode,
        viewMode,
        inverted: Boolean(inverted),
        scrollTop: scrollTop ?? 0,
      }, driveFileId(req));
      res.json({ ok: true });
    } catch (error) {
      if (!sendPageRevisionError(res, error)) res.status(500).json({ error: String(error) });
    }
  });

  return router;
}
