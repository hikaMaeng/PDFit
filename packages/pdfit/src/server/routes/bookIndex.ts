import { Router, type Request } from 'express';
import { sendPageRevisionError } from '../pdf-page-edit/metadata.js';
import {
  BOOK_INDEX_ROUTE, BOOK_INDEX_WRITE_METHOD, parseBookIndexWriteRequest,
  type BookIndexReadResponse, type BookIndexWriteResponse, type IndexBook,
} from '../../common/protocol/book-index/index.js';
import { sanitizeName } from '../services/filesystem.js';
import { isLibraryFolderPath } from '../../common/protocol/library-folder/index.js';
import { resolveMetadataStore, type MetadataStoreResolver } from './metadataStoreResolver.js';

function requestBook(req: Request): IndexBook | null {
  const { driveFileId } = req.query;
  if (driveFileId !== undefined && (typeof driveFileId !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(driveFileId))) return null;
  const folder = req.params.folder;
  if (!isLibraryFolderPath(folder)) return null;
  return { folder, filename: sanitizeName(req.params.filename), driveFileId };
}

// See docs/api.md#book-index for the revision and page mapping contract.
export function createBookIndexRouter(resolver: MetadataStoreResolver): Router {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get(BOOK_INDEX_ROUTE, async (req, res, next) => {
    const book = requestBook(req);
    if (!book) { res.sendStatus(400); return; }
    try {
      const { bookIndex } = await resolveMetadataStore(resolver, req);
      if (!bookIndex) { res.sendStatus(501); return; }
      res.json({ stored: await bookIndex.read(book) } satisfies BookIndexReadResponse);
    } catch (error) { if (!sendPageRevisionError(res, error)) next(error); }
  });
  router[BOOK_INDEX_WRITE_METHOD](BOOK_INDEX_ROUTE, async (req, res, next) => {
    const book = requestBook(req);
    const payload = parseBookIndexWriteRequest(req.body);
    if (!book || !payload) { res.sendStatus(400); return; }
    try {
      const { bookIndex } = await resolveMetadataStore(resolver, req);
      if (!bookIndex) { res.sendStatus(501); return; }
      const stored = await bookIndex.write(book, payload);
      if (!stored) { res.sendStatus(409); return; }
      res.json({ stored } satisfies BookIndexWriteResponse);
    } catch (error) { if (!sendPageRevisionError(res, error)) next(error); }
  });
  return router;
}
