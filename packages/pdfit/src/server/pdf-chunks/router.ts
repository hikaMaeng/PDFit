import { pipeline } from 'node:stream/promises';
import type { Router, Request, Response } from 'express';
import { PDF_CHUNK_STATUS_LIMIT, PDF_CHUNK_STATUS_ROUTE } from '../../common/protocol/pdfChunks.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { matchesReadTag } from '../routes/cachedPdf.js';
import { LibraryFileOperationError } from '../services/libraryFileOperations.js';
import { ChunkUnsupported, type ChunkService } from './service.js';
import { validBook } from './storage.js';

function failure(res: Response, error: unknown) {
  if (res.destroyed || res.headersSent) return;
  res.set('Cache-Control', 'private, no-store');
  if (error instanceof PdfPageEditError && (error.code === 'conflict' || error.code === 'missing')) {
    res.status(error.code === 'conflict' ? 409 : 404).json({ code: error.code });
  } else if (error instanceof LibraryFileOperationError) {
    res.status(error.status).json({ code: error.status === 409 ? 'conflict' : 'missing' });
  } else if (error instanceof ChunkUnsupported || (error as NodeJS.ErrnoException)?.code === 'ENOSPC') {
    res.status(422).json({ code: 'unsupported' });
  } else {
    res.set('Retry-After', '1').status(503).json({ code: 'unavailable' });
  }
}

function positive(value: unknown) {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))
    ? Number(value) : undefined;
}

export function mountChunkRoutes(router: Router, service: ChunkService) {
  router.post(PDF_CHUNK_STATUS_ROUTE, async (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-store');
    const books = req.body?.books;
    if (!Array.isArray(books) || books.length > PDF_CHUNK_STATUS_LIMIT ||
        books.some(book => !book || typeof book !== 'object' || !validBook(book))) {
      res.status(400).json({ code: 'invalid' });
      return;
    }
    try { res.json({ states: await service.states(books) }); }
    catch (error) { failure(res, error); }
  });
  router.post('/:name/files/:filename/chunks', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-store');
    const book = { folder: req.params.name, filename: req.params.filename };
    if (!validBook(book)) { res.status(400).json({ code: 'invalid' }); return; }
    try { res.json({ state: await service.request(book) }); }
    catch (error) { failure(res, error); }
  });
  router.get('/:name/files/:filename/chunks/:part', async (req: Request, res: Response) => {
    const book = { folder: req.params.name, filename: req.params.filename };
    const revision = req.query.pageEditRevision;
    const part = req.params.part;
    res.set('Cache-Control', 'private, no-store');
    if (!validBook(book) || typeof revision !== 'string' || !/^[\w-]{1,200}$/.test(revision)) {
      res.status(400).json({ code: 'invalid' });
      return;
    }
    try {
      if (part === 'manifest') {
        const page = req.query.page === undefined ? 1 : positive(req.query.page);
        if (!page) { res.status(400).json({ code: 'invalid' }); return; }
        const value = await service.open(book, revision, page);
        if (!value) { res.status(202).json({ pending: true }); return; }
        if (!res.destroyed) res.set('X-Pdfit-Chunk-Generation', value.generation).json(value);
        return;
      }
      const id = positive(part);
      const generation = req.query.generation;
      if (!id || typeof generation !== 'string' || !/^[a-f0-9]{64}$/.test(generation)) {
        res.status(400).json({ code: 'invalid' });
        return;
      }
      const chunk = await service.chunk(book, revision, generation, id);
      if (!chunk) { res.status(202).json({ pending: true }); return; }
      const { handle, hash, size } = chunk;
      try {
        if (res.destroyed) return;
        const tag = '"' + hash + '"';
        res.set({ 'X-Pdfit-Chunk-Generation': generation, 'X-Pdfit-Chunk-Id': String(id),
          'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff', ETag: tag });
        if (matchesReadTag(req, tag)) { res.status(304).end(); return; }
        res.type('application/pdf').set('Content-Length', String(size));
        if (req.method === 'HEAD') { res.end(); return; }
        await pipeline(handle.createReadStream({ autoClose: false }), res);
      } finally {
        await handle.close();
      }
    } catch (error) {
      failure(res, error);
    }
  });
}
