import { pipeline } from 'node:stream/promises';
import type { Router, Request, Response } from 'express';
import { PDF_CHUNK_STREAM } from '../../common/protocol/pdfChunks.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { matchesReadTag } from '../routes/cachedPdf.js';
import { LibraryFileOperationError } from '../services/libraryFileOperations.js';
import { ChunkUnsupported, type ChunkService } from './service.js';
import { validBook } from './storage.js';

function failure(res: Response, error: unknown) {
  if (res.destroyed || res.writableEnded) return;
  const status = error instanceof PdfPageEditError ? (error.code === 'conflict' ? 409 : 404)
    : error instanceof LibraryFileOperationError ? error.status
    : error instanceof ChunkUnsupported ? 422 : 503;
  const code = status === 409 ? 'conflict' : status === 404 ? 'missing' : status === 422 ? 'unsupported' : 'unavailable';
  if (res.headersSent) {
    if (!String(res.getHeader('Content-Type')).startsWith(PDF_CHUNK_STREAM)) { res.destroy(); return; }
    // Once a job starts its failure is terminal for this open. A new open may retry it.
    res.end(JSON.stringify({ code, status: status === 503 ? 500 : status }) + '\n');
    return;
  }
  if (status === 503) res.set('Retry-After', '1');
  res.status(status).json({ code });
}

function positive(value: unknown) {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))
    ? Number(value) : undefined;
}

export function mountChunkRoutes(router: Router, service: ChunkService) {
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
        const abort = new AbortController();
        res.once('close', () => abort.abort());
        let heartbeat: NodeJS.Timeout | undefined;
        try {
          const manifest = await service.open(book, revision, progress => {
            if (res.destroyed) return;
            if (!res.headersSent) {
              res.set({ 'Content-Type': PDF_CHUNK_STREAM, 'Cache-Control': 'private, no-store, no-transform',
                'X-Accel-Buffering': 'no' });
              heartbeat = setInterval(() => res.write('\n'), 15_000);
            }
            res.write(JSON.stringify(progress) + '\n');
          }, abort.signal);
          if (res.destroyed) return;
          if (res.headersSent) res.end(JSON.stringify(manifest) + '\n');
          else res.set('X-Pdfit-Chunk-Generation', manifest.generation).json(manifest);
        } finally {
          clearInterval(heartbeat);
        }
        return;
      }
      const id = positive(part);
      const generation = req.query.generation;
      if (!id || typeof generation !== 'string' || !/^[a-f0-9]{64}$/.test(generation)) {
        res.status(400).json({ code: 'invalid' });
        return;
      }
      const chunk = await service.chunk(book, revision, generation, id);
      if (!chunk) { res.set('Retry-After', '1').status(503).json({ code: 'repairing' }); return; }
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
