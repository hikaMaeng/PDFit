import { Router, type Request, type RequestHandler, type Response, type Router as ExpressRouter } from 'express';
import { sendPageRevisionError } from '../../pdf-page-edit/metadata.js';
import { CLIP_COUNT_HEADER, CLIP_COUNT_REVISION_HEADER, type BookmarkRecord, type CreateBookmarkRequest, type UpdateBookmarkRequest } from '../../../common/protocol/bookmarks/index.js';
import type { AiModelProgress } from '../../../common/protocol/ai-model/index.js';
import { resolveMetadataStore, type MetadataStoreResolver } from '../../routes/metadataStoreResolver.js';

/** Clip OCR hook (local runtime). Absent where the runtime does not run OCR. */
export interface BookmarkOcrQueue {
  enqueueBookmark(bookmark: import('../../../common/protocol/bookmarks/index.js').BookmarkRecord): Promise<boolean>;
  bookmarkModelPhase?(id: string): AiModelProgress | undefined;
}

const BOOKMARK_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validColor(value: unknown): value is string { return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value); }
function validRect(rect: CreateBookmarkRequest['rect']) {
  return rect != null && rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 &&
    Number.isFinite(rect.x + rect.width) && Number.isFinite(rect.y + rect.height);
}

function validCapture(body: Pick<CreateBookmarkRequest, 'pageIndex' | 'rect' | 'imageMimeType' | 'imageBase64'>) {
  return Number.isInteger(body.pageIndex) && body.pageIndex >= 0 && validRect(body.rect) &&
    (body.imageMimeType === 'image/png' || body.imageMimeType === 'image/webp') &&
    typeof body.imageBase64 === 'string' && body.imageBase64.length > 0;
}

export function validBookmarkRequest(value: unknown): value is CreateBookmarkRequest {
  if (!value || typeof value !== 'object') return false;
  const body = value as CreateBookmarkRequest;
  return validCapture(body) &&
    validColor(body.borderColor) && (body.fillColor == null || validColor(body.fillColor)) &&
    (body.fillOpacity == null || (body.fillOpacity >= 0 && body.fillOpacity <= 1)) &&
    (body.operationId == null || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.operationId));
}
export function validBookmarkUpdate(body: unknown): body is UpdateBookmarkRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const update = body as UpdateBookmarkRequest;
  if (update.capture !== undefined) {
    const capture = update.capture;
    return Object.keys(update).length === 1 && !!capture && validCapture(capture) &&
      validRect(capture.previousRect) && capture.imageBase64.length <= 16 * 1024 * 1024;
  }
  return (update.borderColor === undefined || validColor(update.borderColor))
    && (update.fillColor == null || validColor(update.fillColor))
    && (update.fillOpacity === undefined || (typeof update.fillOpacity === 'number' && update.fillOpacity >= 0 && update.fillOpacity <= 1))
    && (update.comment == null || typeof update.comment === 'string');
}

function asyncRoute(handler: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return (req, res, next) => { void handler(req, res).catch((error) => { if (!sendPageRevisionError(res, error)) next(error); }); };
}

export function createBookmarksRouter(storeResolver: MetadataStoreResolver, ocr?: BookmarkOcrQueue): ExpressRouter {
  const router = Router();
  const withModelPhase = (bookmark: BookmarkRecord): BookmarkRecord => {
    const phase = ocr?.bookmarkModelPhase?.(bookmark.id);
    return phase && bookmark.ocr?.status === 'pending'
      ? { ...bookmark, ocr: { ...bookmark.ocr, modelPhase: phase } }
      : bookmark;
  };
  router.get('/ids', asyncRoute(async (req, res) => {
    const store = await resolveMetadataStore(storeResolver, req);
    res.json(store.listBookmarkIds ? await store.listBookmarkIds() : (await store.listAllBookmarks()).map(row => row.id));
  }));
  router.get('/', asyncRoute(async (req, res) => res.json((await (await resolveMetadataStore(storeResolver, req)).listAllBookmarks()).map(withModelPhase))));
  router.get('/:folder/:filename', asyncRoute(async (req, res) => res.json((await (await resolveMetadataStore(storeResolver, req)).listBookmarks(req.params.folder, req.params.filename, typeof req.query.driveFileId === 'string' ? req.query.driveFileId : undefined)).map(withModelPhase))));
  // Reads the clip's text again, for example after an AI server was configured.
  // Registered before the create route, which would otherwise take `/<id>/ocr` as
  // folder `<id>` and file `ocr`. A non-UUID id falls through to that route.
  router.post('/:id/ocr', (req, res, next) => { if (!BOOKMARK_ID_PATTERN.test(req.params.id)) { next(); return; } asyncRoute(async () => {
    const store = await resolveMetadataStore(storeResolver, req);
    if (!ocr || !store.getBookmark || !store.setBookmarkOcr) return res.status(501).json({ error: 'Clip OCR is not available in this runtime.' });
    const bookmark = await store.getBookmark(req.params.id);
    if (!bookmark) return res.status(404).json({ error: 'bookmark not found' });
    if (bookmark.pageDeleted) return res.status(409).json({ error: 'The source page was deleted.' });
    if (!(await ocr.enqueueBookmark(bookmark))) return res.status(404).json({ error: 'The clip\'s PDF is not in the local library.' });
    return res.status(202).json({ status: 'pending' });
  })(req, res, next); });
  router.post('/:folder/:filename', asyncRoute(async (req, res) => {
    if (!validBookmarkRequest(req.body)) return res.status(400).json({ error: 'invalid bookmark' });
    const store = await resolveMetadataStore(storeResolver, req);
    const driveFileId = typeof req.query.driveFileId === 'string' ? req.query.driveFileId : undefined;
    const created = await store.createBookmark(req.params.folder, req.params.filename, req.body, driveFileId);
    // OCR runs after the response: the clip is saved even when no text can be read.
    if (ocr && !driveFileId && store.setBookmarkOcr && !created.ocr) {
      const queued = await ocr.enqueueBookmark(created).catch(() => false);
      if (queued) return res.status(201).json({ ...created, ocr: { status: 'pending', text: null, source: null, error: null, updatedAt: null } });
    }
    return res.status(201).json(created);
  }));
  router.patch('/:id', asyncRoute(async (req, res) => {
    const body = req.body as UpdateBookmarkRequest;
    if (!validBookmarkUpdate(body)) return res.status(400).json({ error: 'invalid bookmark update' });
    const store = await resolveMetadataStore(storeResolver, req);
    const result = await store.updateBookmark(req.params.id, body);
    if (body.capture && !result) return res.status(409).json({ error: 'Clip changed or no longer available.' });
    if (body.capture && result && ocr && store.setBookmarkOcr) {
      const queued = await ocr.enqueueBookmark(result).catch(() => false);
      if (queued) return res.json({ ...result, ocr: { status: 'pending', text: null, source: null, error: null, updatedAt: null } });
    }
    return result ? res.json(result) : res.status(404).json({ error: 'bookmark not found' });
  }));
  router.delete('/:id', asyncRoute(async (req, res) => {
    const count = await (await resolveMetadataStore(storeResolver, req)).deleteBookmark(req.params.id);
    if (count) {
      res.set(CLIP_COUNT_HEADER, String(count.clipCount));
      res.set(CLIP_COUNT_REVISION_HEADER, String(count.clipCountRevision));
    }
    return res.status(204).end();
  }));
  return router;
}
