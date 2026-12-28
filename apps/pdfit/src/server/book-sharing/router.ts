import { Router, type Request, type Response, type RequestHandler } from 'express';
import {
  parseShareBooks, parseSharedBookProgress, sharingId, SHARE_OUTGOING, SHARE_RECIPIENTS, type ReceivedBooks, type ShareRecipients,
  type ShareBooksResponse, type SharedBook, type SharedBookProgress,
} from '@pdfit/pdfit/common/protocol/book-sharing';
import { matchesReadTag, type createPdfitCommonRouterAssembly } from '@pdfit/pdfit/server';
import type { AccountScope } from '../accounts/index.js';
import { BookSharingError, fingerprintPdf, publishStagedPdf, removeStagedPdf, sharedPdfPath } from './files.js';
import { readSharedProgress, saveSharedProgress, selectShareBooks, type BookShareStore, type ShareMaterial } from './store.js';
import { registerShareSource } from './sources.js';
import type { InboxCopies } from './copies.js';

type Filesystem = ReturnType<typeof createPdfitCommonRouterAssembly>['filesystem'];

function route(work: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return (req, res, next) => {
    void work(req, res).catch((error: unknown) => {
      if (res.destroyed) return;
      if (error instanceof BookSharingError) res.status(error.status).json({ error: error.code });
      else if (error && typeof error === 'object' && 'code' in error && error.code === 'LIBRARY_OFFLINE') {
        res.status(503).json({ error: 'LIBRARY_OFFLINE' });
      } else next(error);
    });
  };
}

export function createBookShareRouter(scope: AccountScope, fs: Filesystem, store: BookShareStore, root: string, copies: InboxCopies) {
  const router = Router();
  const { accountId, pool } = scope;
  let sending = false;

  router.get('/library', route(async (_req, res) => {
    res.json({ incoming: await copies.list() });
  }));
  router.get('/', route(async (_req, res) => {
    const { incoming } = await store.list(accountId, pool);
    res.json({ incoming } satisfies ReceivedBooks);
  }));
  router.get(SHARE_OUTGOING, route(async (req, res) => {
    const { folder, filename } = req.query;
    if (typeof folder !== 'string' || !folder || folder.length > 512 || typeof filename !== 'string'
        || filename.length > 255 || !/\.pdf$/i.test(filename)) throw new BookSharingError(400, 'INVALID_SHARE');
    res.set('Cache-Control', 'no-store').json({ grants: await store.outgoing(accountId, pool, folder, filename) });
  }));
  router.get(SHARE_RECIPIENTS, route(async (_req, res) => {
    res.json({ accounts: await store.recipients(accountId) } satisfies ShareRecipients);
  }));
  router.post('/', route(async (req, res) => {
    const input = parseShareBooks(req.body);
    if (!input || input.recipient === accountId) throw new BookSharingError(400, 'INVALID_SHARE');
    if (sending) throw new BookSharingError(409, 'SHARE_IN_PROGRESS');
    sending = true;
    const abort = new AbortController();
    const cancel = () => abort.abort();
    res.once('close', cancel);
    const stages: ShareMaterial[] = [];
    try {
      if (!await store.recipientExists(input.recipient)) throw new BookSharingError(404, 'RECIPIENT_UNAVAILABLE');
      // One SQL statement fixes the membership before any of the PDF reads begin.
      const rows = await selectShareBooks(pool, input);
      if (!rows.length) throw new BookSharingError(404, 'BOOK_UNAVAILABLE');
      const queued = await pool.query(`SELECT FROM pdf_chunk_writeback w
        JOIN jsonb_to_recordset($1::jsonb) AS selected(folder text, filename text) USING(folder, filename) LIMIT 1`,
        [JSON.stringify(rows)]);
      if (queued.rowCount) throw new BookSharingError(409, 'BOOK_UNAVAILABLE');
      const seen = new Set<string>();
      for (const { folder, filename } of rows) {
        const snapshot = await fingerprintPdf(fs, fs.getFilePath(folder, filename), abort.signal, root);
        const material: ShareMaterial = { ...snapshot, stage: snapshot.stage!, name: filename };
        if (seen.has(material.digest)) await removeStagedPdf(material.stage);
        else {
          seen.add(material.digest);
          stages.push(material);
          material.sourceId = await registerShareSource(pool, folder, filename);
        }
      }
      abort.signal.throwIfAborted();
      const count = await store.send(accountId, input.recipient, stages,
        book => publishStagedPdf(book.stage, root, book.digest));
      res.status(201).json({ count } satisfies ShareBooksResponse);
    } finally {
      try {
        const results = await Promise.allSettled(stages.map(book => removeStagedPdf(book.stage)));
        if (results.some(result => result.status === 'rejected')) console.warn('[book sharing] Temporary PDF cleanup failed.');
      } finally {
        res.off('close', cancel);
        sending = false;
      }
    }
  }));

  router.param('id', (_req, res, next, value: string) => { sharingId.test(value) ? next() : res.sendStatus(404); });
  router.delete('/grants/:id', route(async (req, res) => {
    res.sendStatus(await store.revoke(accountId, req.params.id, root) ? 204 : 404);
  }));

  router.delete('/incoming/:id', route(async (req, res) => {
    // The grant survives moves. Never remove a file by a stale path from the browser.
    res.sendStatus(await copies.dismiss(req.params.id) ? 204 : 404);
  }));

  async function authorized(bookId: string, version: unknown = undefined) {
    const book = await store.find(accountId, bookId);
    if (!book) throw new BookSharingError(404, 'BOOK_UNAVAILABLE');
    if (version !== undefined && version !== book.versionId) throw new BookSharingError(409, 'SOURCE_CHANGED');
    return book;
  }

  router.get('/books/:id', route(async (req, res) => {
    const { id, name, from, fromEmail, size, versionId } = await authorized(req.params.id);
    res.json({ id, name, from, fromEmail, size, versionId } satisfies SharedBook);
  }));
  router.get('/books/:id/progress', route(async (req, res) => {
    const page = await readSharedProgress(pool, await authorized(req.params.id, req.query.version));
    res.json({ page } satisfies SharedBookProgress);
  }));
  router.put('/books/:id/progress', route(async (req, res) => {
    const input = parseSharedBookProgress(req.body);
    if (!input || input.page === null) throw new BookSharingError(400, 'INVALID_PAGE');
    await saveSharedProgress(pool, await authorized(req.params.id, req.query.version), input.page);
    res.sendStatus(204);
  }));
  router.get('/books/:id/pdf', route(async (req, res) => {
    const book = await authorized(req.params.id, req.query.version);
    const tag = '"' + book.digest + '"';
    res.set('ETag', tag).set('X-Content-Type-Options', 'nosniff');
    if (!req.get('If-Match') && matchesReadTag(req, tag)) { res.status(304).end(); return; }
    res.type('application/pdf');
    await new Promise<void>((resolve, reject) => {
      res.sendFile(sharedPdfPath(root, book.digest), { cacheControl: false, lastModified: false }, (error) => {
        if (!error) resolve();
        else if (res.headersSent) { res.destroy(); resolve(); }
        else if ('status' in error && error.status === 404) reject(new BookSharingError(404, 'BOOK_UNAVAILABLE'));
        else if ('status' in error && error.status === 416) { res.sendStatus(416); resolve(); }
        else reject(error);
      });
    });
  }));
  return router;
}
