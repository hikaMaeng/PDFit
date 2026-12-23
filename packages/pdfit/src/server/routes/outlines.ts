import { Router, type Request, type Response } from 'express';
import { sendPageRevisionError } from '../pdf-page-edit/metadata.js';
import { sanitizeName } from '../services/filesystem.js';
import { resolveMetadataStore, type MetadataStoreResolver } from './metadataStoreResolver.js';
import { parseBookOutlineEntries, type BookOutlinePayload } from '../../common/protocol/outlines/index.js';
import { bookTitleFromFilename, createYes24PublicBookLookup } from '../services/tagSuggestion.js';

const DRIVE_FILE_ID = /^[A-Za-z0-9_-]{1,256}$/;

function driveFileId(req: Request): string | undefined {
  const value = typeof req.query.driveFileId === 'string' ? req.query.driveFileId : undefined;
  if (value && !DRIVE_FILE_ID.test(value)) throw new Error('Invalid Drive file ID.');
  return value;
}

/**
 * `/api/outlines/:folder/:filename`: the stored table of contents of one book.
 * GET returns `{ entries }` or 404. PUT replaces the outline, or initializes it when
 * If-None-Match is `*`. DELETE stores an empty outline to suppress automatic initialization.
 */
export function createOutlinesRouter(metadataStoreResolver: MetadataStoreResolver, request?: typeof fetch,
  catalog?: import('../postgres/readerCatalog.js').ReaderCatalog): Router {
  const router = Router();
  const lookupBook = createYes24PublicBookLookup(request);

  router.get('/:folder/:filename/yes24', async (req: Request, res: Response) => {
    const isbn = req.query.isbn;
    if (isbn !== undefined && (typeof isbn !== 'string' || !/^97[89]\d{10}$/.test(isbn))) {
      res.status(400).json({ error: 'Invalid ISBN.' });
      return;
    }
    try {
      await resolveMetadataStore(metadataStoreResolver, req);
      const filename = sanitizeName(req.params.filename);
      const title = bookTitleFromFilename(filename);
      if (!title || title.length > 250) { res.sendStatus(404); return; }
      const lookup = async () => {
        try {
          const book = await lookupBook(title, { isbn });
          return book.tableOfContents ? { title: book.matchedTitle, contents: book.tableOfContents } : null;
        } catch (error) {
          if ((error as { status?: number }).status === 404) return null;
          throw error;
        }
      };
      const result = catalog
        ? await catalog.bookstoreContents({ folder: req.params.folder, filename }, isbn, lookup)
        : await lookup();
      if (!result) { res.sendStatus(404); return; }
      res.json(result);
    } catch (error) {
      res.sendStatus((error as { status?: number }).status === 404 ? 404 : 502);
    }
  });

  router.get('/:folder/:filename', async (req: Request, res: Response) => {
    try {
      const store = await resolveMetadataStore(metadataStoreResolver, req);
      if (!store.getBookOutline) { res.status(501).json({ error: 'Stored outlines are not supported.' }); return; }
      const entries = await store.getBookOutline(req.params.folder, sanitizeName(req.params.filename), driveFileId(req));
      if (entries === null) { res.status(404).json({ error: 'No stored outline.' }); return; }
      const payload: BookOutlinePayload = { entries };
      res.set('Cache-Control', 'no-store').json(payload);
    } catch (error) {
      if (!sendPageRevisionError(res, error)) res.status(500).json({ error: String(error) });
    }
  });

  router.put('/:folder/:filename', async (req: Request, res: Response) => {
    const entries = parseBookOutlineEntries((req.body as Partial<BookOutlinePayload> | undefined)?.entries);
    if (!entries) { res.status(400).json({ error: 'Invalid outline.' }); return; }
    const compare = req.body?.expectedEntries !== undefined;
    const expected = compare ? parseBookOutlineEntries(req.body.expectedEntries, { allowEmpty: true }) : null;
    if (compare && (!expected || req.get('If-None-Match') === '*')) { res.status(400).json({ error: 'Invalid outline comparison.' }); return; }
    try {
      const store = await resolveMetadataStore(metadataStoreResolver, req);
      const folder = req.params.folder;
      const filename = sanitizeName(req.params.filename);
      const id = driveFileId(req);
      if (req.get('If-None-Match') === '*') {
        if (!store.initializeBookOutline) { res.status(501).json({ error: 'Outline initialization is not supported.' }); return; }
        const initialized = await store.initializeBookOutline(folder, filename, entries, id);
        if (!initialized) { res.status(412).json({ error: 'An outline is already stored.' }); return; }
      } else if (expected) {
        if (!store.compareBookOutline) { res.status(501).json({ error: 'Conditional outline editing is not supported.' }); return; }
        if (!await store.compareBookOutline(folder, filename, expected, entries, id)) { res.status(412).json({ error: 'The stored outline changed.' }); return; }
      } else {
        if (!store.setBookOutline) { res.status(501).json({ error: 'Stored outlines are not supported.' }); return; }
        await store.setBookOutline(folder, filename, entries, id, req.body?.generated === true);
      }
      res.json({ ok: true });
    } catch (error) {
      if (!sendPageRevisionError(res, error)) res.status(500).json({ error: String(error) });
    }
  });

  router.delete('/:folder/:filename', async (req: Request, res: Response) => {
    try {
      const store = await resolveMetadataStore(metadataStoreResolver, req);
      if (!store.setBookOutline) { res.status(501).json({ error: 'Stored outlines are not supported.' }); return; }
      await store.setBookOutline(req.params.folder, sanitizeName(req.params.filename), [], driveFileId(req));
      res.sendStatus(204);
    } catch (error) {
      if (!sendPageRevisionError(res, error)) res.status(500).json({ error: String(error) });
    }
  });

  return router;
}
