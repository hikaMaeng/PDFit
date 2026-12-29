import { raw, Router, type Request, type Response, type RequestHandler } from 'express';
import { isStickerId, maxPngBytes, parseTags, stickerTagsHeader, type StickerList } from '../../../common/protocol/stickers/index.js';
import { resolveMetadataStore, type MetadataStoreResolver } from '../../routes/metadataStoreResolver.js';
import { loadCatalog, prepareSticker, stickerImage, uploadSticker } from './files.js';

function handle(action: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return (req, res, next) => { void action(req, res).catch(next); };
}

export function stickerRouter(resolver: MetadataStoreResolver) {
  const router = Router();
  const resolve = (req: Request) => resolveMetadataStore(resolver, req);
  router.get('/', handle(async (req, res) => {
    const store = await resolve(req);
    const { items, offline } = await loadCatalog(store.stickerRoots);
    res.json({ stickers: await store.stickers.list(items), offline } satisfies StickerList);
  }));
  router.get('/pages', handle(async (req, res) => {
    const doc = req.query.documentId;
    if (typeof doc !== 'string' || !doc || doc.length > 4096) return res.sendStatus(400);
    res.json(await (await resolve(req)).stickers.pages(doc));
  }));
  router.post('/counts', handle(async (req, res) => {
    const ids = req.body?.documents;
    if (!Array.isArray(ids) || ids.length > 500 || !ids.every(id => typeof id === 'string' && id.length <= 4096))
      return res.sendStatus(400);
    res.json(await (await resolve(req)).stickers.counts(ids));
  }));
  router.post('/', raw({ type: 'image/png', limit: maxPngBytes, inflate: false }), handle(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(415);
    let tags: string[] | null;
    try { tags = parseTags(JSON.parse(decodeURIComponent(req.get(stickerTagsHeader) ?? '[]'))); }
    catch { return res.sendStatus(400); }
    if (!tags) return res.sendStatus(400);
    const store = await resolve(req);
    try { res.status(201).json(await uploadSticker(store, req.body, tags)); }
    catch (err) {
      if (err instanceof Error && 'code' in err) throw err;
      res.sendStatus(422);
    }
  }));
  router.delete('/:id', handle(async (req, res) => {
    const id = req.params.id;
    if (!isStickerId(id)) return res.sendStatus(400);
    if (!id.startsWith('private-')) return res.sendStatus(403);
    res.sendStatus(await (await resolve(req)).stickers.remove(id) ? 204 : 404);
  }));
  router.put('/:id', handle(async (req, res) => {
    const tags = parseTags(req.body?.tags);
    if (!isStickerId(req.params.id) || !tags) return res.sendStatus(400);
    const store = await resolve(req);
    if (!await prepareSticker(store, req.params.id)) return res.sendStatus(404);
    await store.stickers.tag(req.params.id, tags);
    res.sendStatus(204);
  }));
  router.get('/:id', handle(async (req, res) => {
    if (!isStickerId(req.params.id)) return res.sendStatus(400);
    const bytes = await stickerImage((await resolve(req)).stickerRoots, req.params.id, req.query.thumb === '1');
    if (!bytes) return res.sendStatus(404);
    res.type('png').set('Cache-Control', 'private, no-store').send(bytes);
  }));
  return router;
}
