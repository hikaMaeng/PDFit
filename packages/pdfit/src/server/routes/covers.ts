import fs from 'node:fs';
import path from 'node:path';
import { raw, Router, type ErrorRequestHandler, type Request, type Response } from 'express';
import sharp from 'sharp';
import { isLocalCoverSource, MAX_COVER_IMAGE_BYTES, MAX_LOCAL_COVER_PIXELS, sniffCoverImageType, THUMBNAIL_HEIGHT, THUMBNAIL_WIDTH, type BookCoverSource, type CoverImageType } from '../../common/protocol/covers/index.js';
import { sanitizeName } from '../services/filesystem.js';
import { LibraryFileOperationError, type LibraryFileOperations } from '../services/libraryFileOperations.js';
import type { FilesystemService } from '../services/types.js';
import type { CoverOverrideStore } from '../covers/coverOverrideStore.js';
import { createCoverImageCache } from '../covers/coverImageCache.js';
import { downloadCoverImage, findBookCoverCandidates, isAllowedCoverImageUrl } from '../covers/coverSources.js';
import { THUMBNAIL_JPEG_QUALITY } from '../thumbnails/thumbnailStore.js';

async function coverThumbnail(bytes: Buffer, type: CoverImageType): Promise<{ bytes: Buffer; type: CoverImageType }> {
  const image = sharp(bytes, { limitInputPixels: MAX_LOCAL_COVER_PIXELS, failOn: 'warning' });
  const meta = await image.metadata();
  if (type !== 'image/png' && meta.width <= THUMBNAIL_WIDTH && meta.height <= THUMBNAIL_HEIGHT && !meta.orientation && !meta.hasProfile && (meta.pages ?? 1) === 1) {
    await image.stats(); // Validate the pixels even when the original already fits.
    return { bytes, type };
  }
  const scaled = image.autoOrient()
    .resize({ width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT, fit: 'inside', withoutEnlargement: true });
  if (type === 'image/png') {
    // The card displays transparent pixels on white. JPEG has no alpha channel.
    const jpeg = await scaled.flatten({ background: '#fff' }).jpeg({ quality: THUMBNAIL_JPEG_QUALITY, mozjpeg: true }).toBuffer();
    return { bytes: jpeg, type: 'image/jpeg' };
  }
  return { bytes: await scaled.jpeg({ quality: THUMBNAIL_JPEG_QUALITY, force: false }).toBuffer(), type };
}

export interface CoversRouterOptions {
  filesystem?: FilesystemService;
  store: CoverOverrideStore;
  fileOperations?: Pick<LibraryFileOperations, 'withPaths' | 'listCoverOverrides'>;
  /** `covers-changed` tells other clients to reload the cover version list; it is not a library change. */
  notifyChange?: (event: 'covers-changed') => void;
  /** Injected for tests; defaults to the global fetch. */
  request?: typeof fetch;
  /**
   * Whether the library holds this file, answered from the metadata index so an
   * unreachable library volume neither blocks the server nor reports a present file as
   * missing. Without it the file is checked on disk, asynchronously.
   */
  hasFile?: (folder: string, filename: string) => Promise<boolean>;
  /** Directory where previewed candidate images are staged; without it they are kept in memory. */
  stagingDir?: string;
  /** Maps a document route to the storage identity after checking its library access. */
  resolveTarget?: (req: Request, requested: { folder: string; filename: string }) =>
    Promise<{ folder: string; filename: string } | null>;
}

const SOURCES = new Set<BookCoverSource>(['YES24', 'Open Library']);
const readLocalImage = raw({ type: 'application/octet-stream', limit: MAX_COVER_IMAGE_BYTES, inflate: false });
const localImageReadError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) { next(error); return; }
  if (error.status === 413) { res.status(413).json({ error: 'Cover image is too large.' }); return; }
  if (error.status === 415) { res.status(415).json({ error: 'Unsupported cover image encoding.' }); return; }
  res.status(400).json({ error: 'Could not read the cover image.' });
};

function textParam(value: unknown, max = 500): string | null {
  return typeof value === 'string' && value.trim() && value.length <= max ? value : null;
}

/**
 * Real-book covers for local library files.
 *   GET    /                       every replaced cover: [{ folder, filename, version, source, title }]
 *   GET    /candidates?q=[&source=] candidates from YES24 and Open Library (or one of them), best title match first
 *   GET    /preview?url=           a candidate image through the server (allowed hosts only)
 *   PUT    /   {folder, filename, imageUrl, source, title, pageUrl?}   download and apply
 *   PUT    /image?folder=&filename=&source=&title=   apply local image bytes
 *   DELETE /?folder=&filename=     restore the rendered first page
 */
export function createCoversRouter(options: CoversRouterOptions): Router {
  const router = Router({ mergeParams: true });
  const { filesystem, store } = options;
  const fileOperations = options.fileOperations;
  const request = options.request ?? fetch;

  const images = createCoverImageCache(async (url) => {
    const image = await downloadCoverImage(url, { request });
    return { ...image, ...await coverThumbnail(image.bytes, image.type) };
  }, { dir: options.stagingDir });

  const fileExists = async (folder: string, filename: string): Promise<boolean> => {
    if (options.hasFile) {
      try { return await options.hasFile(folder, filename); } catch { return false; }
    }
    if (!filesystem) return false;
    try {
      const filePath = path.resolve(filesystem.getFolderPath(folder), sanitizeName(filename));
      return (await filesystem.volume.run(async () => {
        await filesystem.checkLocalPath?.(filePath);
        return fs.promises.stat(filePath);
      })).isFile();
    } catch {
      return false;
    }
  };

  const withFile = <T>(folder: string, filename: string, operation: () => Promise<T>) => fileOperations
    ? fileOperations.withPaths([{ folder, filename }], operation)
    : operation();

  const fail = (res: Response, error: unknown, status = 500) => {
    if (error instanceof LibraryFileOperationError) res.status(error.status).json({ error: error.message });
    else res.status(status).json({ error: String(error) });
  };

  const saveCover = async (res: Response, folder: string, filename: string, image: Parameters<CoverOverrideStore['set']>[2], meta: Parameters<CoverOverrideStore['set']>[3]) => {
    const record = await withFile(folder, sanitizeName(filename), async () => {
      if (!(await fileExists(folder, filename))) throw new LibraryFileOperationError(404, 'File not found.');
      return store.set(folder, sanitizeName(filename), image, meta);
    });
    options.notifyChange?.('covers-changed');
    res.json({ ...(options.resolveTarget ? {} : { folder: record.folder, filename: record.filename }),
      version: record.version, source: record.source, title: record.title });
  };

  router.get('/', async (_req: Request, res: Response) => {
    try {
      const records = fileOperations ? await fileOperations.listCoverOverrides() : await store.list();
      res.json({ overrides: records.map(({ folder, filename, version, source, title }) => ({ folder, filename, version, source, title })) });
    } catch (error) {
      res.status(500).json({ error: String(error) });
    }
  });

  router.get('/candidates', async (req: Request, res: Response) => {
    const query = textParam(req.query.q, 200);
    if (!query) { res.status(400).json({ error: 'q is required (at most 200 characters).' }); return; }
    const source = typeof req.query.source === 'string' ? req.query.source : null;
    if (source !== null && !SOURCES.has(source as BookCoverSource)) { res.status(400).json({ error: 'source must be YES24 or Open Library.' }); return; }
    if (res.destroyed) return;

    const controller = new AbortController();
    // See docs/api.md for the candidate lookup cancellation contract.
    const cancelLookup = () => controller.abort();
    res.once('close', cancelLookup);
    try {
      res.setHeader('Cache-Control', 'no-store');
      const result = await findBookCoverCandidates(query, { request, signal: controller.signal, ...(source ? { sources: [source as BookCoverSource] } : {}) });
      if (!controller.signal.aborted) res.json(result);
    } catch (error) {
      if (!controller.signal.aborted) res.status(502).json({ error: String(error) });
    } finally {
      res.off('close', cancelLookup);
    }
  });

  router.get('/preview', async (req: Request, res: Response) => {
    const url = textParam(req.query.url, 500);
    if (!url || !isAllowedCoverImageUrl(url)) { res.status(400).json({ error: 'url must be a cover image from an allowed host.' }); return; }
    try {
      const image = await images.get(url);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.type(image.type).send(image.bytes);
    } catch (error) {
      res.status(502).json({ error: String(error) });
    }
  });

  router.put('/', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const folder = typeof body.folder === 'string' ? body.folder : null;
    const filename = textParam(body.filename);
    const imageUrl = textParam(body.imageUrl);
    const title = textParam(body.title, 300) ?? '';
    const pageUrl = textParam(body.pageUrl) ?? undefined;
    const source = typeof body.source === 'string' && SOURCES.has(body.source as BookCoverSource) ? body.source as BookCoverSource : null;
    if (folder === null || !filename || !imageUrl || !source) { res.status(400).json({ error: 'folder, filename, imageUrl and source are required.' }); return; }
    if (!isAllowedCoverImageUrl(imageUrl)) { res.status(400).json({ error: 'imageUrl must be a cover image from an allowed host.' }); return; }
    try {
      const target = options.resolveTarget ? await options.resolveTarget(req, { folder, filename }) : { folder, filename };
      if (!target || !(await fileExists(target.folder, target.filename))) { res.status(404).json({ error: 'File not found.' }); return; }
      const image = await images.get(imageUrl);
      await saveCover(res, target.folder, target.filename, image, { source, title, imageUrl, pageUrl });
    } catch (error) {
      fail(res, error, 502);
    }
  });

  // See docs/api.md for the local cover body and validation limits.
  router.put('/image', readLocalImage, async (req: Request, res: Response) => {
    const folder = typeof req.query.folder === 'string' ? req.query.folder : null;
    const filename = textParam(req.query.filename);
    const title = textParam(req.query.title, 300) ?? '';
    const source = req.query.source;
    if (folder === null || !filename || !isLocalCoverSource(source)) { res.status(400).json({ error: 'folder, filename and local image source are required.' }); return; }
    if (!req.is('application/octet-stream')) { res.status(415).json({ error: 'Send cover image bytes as application/octet-stream.' }); return; }
    const bytes: unknown = req.body;
    const type = Buffer.isBuffer(bytes) ? sniffCoverImageType(bytes) : null;
    if (!Buffer.isBuffer(bytes) || !type) { res.status(400).json({ error: 'Choose a JPEG, PNG or WebP cover image.' }); return; }
    let target: { folder: string; filename: string } | null;
    try {
      target = options.resolveTarget ? await options.resolveTarget(req, { folder, filename }) : { folder, filename };
      if (!target || !(await fileExists(target.folder, target.filename))) { res.status(404).json({ error: 'File not found.' }); return; }
    } catch (error) { fail(res, error); return; }
    let thumbnail: Awaited<ReturnType<typeof coverThumbnail>>;
    try {
      thumbnail = await coverThumbnail(bytes, type);
    } catch {
      res.status(400).json({ error: 'The cover image is unreadable or exceeds 24 megapixels.' });
      return;
    }
    try {
      await saveCover(res, target.folder, target.filename, thumbnail, { source, title });
    } catch (error) {
      fail(res, error);
    }
  }, localImageReadError);

  router.delete('/', async (req: Request, res: Response) => {
    const folder = typeof req.query.folder === 'string' ? req.query.folder : null;
    const filename = textParam(req.query.filename);
    if (folder === null || !filename) { res.status(400).json({ error: 'folder and filename are required.' }); return; }
    try {
      const target = options.resolveTarget ? await options.resolveTarget(req, { folder, filename }) : { folder, filename };
      if (!target) { res.status(404).json({ error: 'File not found.' }); return; }
      const safeName = sanitizeName(target.filename);
      const removed = await withFile(target.folder, safeName, () => store.remove(target.folder, safeName));
      if (removed) options.notifyChange?.('covers-changed');
      res.json({ removed });
    } catch (error) {
      fail(res, error);
    }
  });

  return router;
}
