import { Router, type Request, type Response } from 'express';
import { LIBRARY_VOLUME_COOLDOWN_MS, LibraryOfflineError } from '../services/libraryVolume.js';
import type { OcrService } from '../ocr/ocrService.js';
import { createAiProgressResponse } from '../services/aiProgressResponse.js';
import { PDF_PAGE_REVISION_HEADER } from '../../common/protocol/pdf-page-edit/index.js';
import { isLibraryFolderPath } from '../../common/protocol/library-folder/index.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';
import { PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { sendPageRevisionError } from '../pdf-page-edit/metadata.js';
import { PAGE_OCR_PATH, PAGE_OCR_TEXT_LAYER_PATH, PAGE_OCR_WRITE_ROUTE, parsePageOcrWriteRequest } from '../../common/protocol/ocr/index.js';
import { parsePageSpeechRequest } from '../../common/protocol/ocr/speech.js';

function scanBook(input: Record<string, unknown>) {
  const { folder, filename } = input;
  if (!isLibraryFolderPath(folder)
    || typeof filename !== 'string' || filename.length > 500 || /[/\\\0]/.test(filename)
    || !filename.toLowerCase().endsWith('.pdf')) return null;
  return { folder, filename };
}

/**
 * Page OCR for local library files.
 *   GET /page?folder&filename&pageIndex  ->  saved result or 204
 *   POST /page  { folder, filename, pageIndex }  ->  { text, source, cached, pageIndex, pageCount, durationMs }
 * `source` is `text-layer` (the PDF's own text), `vision` (AI server, for pages without
 * a text layer), `ocr-search-index` (saved text without OCR metadata), `blank` (saved without text), or `none`
 * (no text layer and no vision model configured).
 */
export function createOcrRouter(ocr: OcrService, edits?: PageEditCoordinator): Router {
  const router = Router();
  const write = <T>(req: Request, book: { folder: string; filename: string }, work: () => Promise<T>) =>
    edits ? edits.write(book, req.get(PDF_PAGE_REVISION_HEADER), work) : work();
  const scan = ocr.scan;
  // see packages/pdfit/docs/api.md#document-scan
  router.get('/scan/config', async (_req, res, next) => {
    try { res.set('Cache-Control', 'no-store').json({ configured: await ocr.hasVisionServer() }); }
    catch (error) { next(error); }
  });
  if (scan) {
    router.get('/scan', async (req, res, next) => {
      const book = scanBook(req.query);
      if (!book) { res.status(400).json({ error: 'A PDF folder and filename are required.' }); return; }
      try { res.set('Cache-Control', 'no-store').json({ job: await scan.get(book.folder, book.filename) }); }
      catch (error) { next(error); }
    });
    router.get('/scan/pages', async (req, res) => {
      const book = scanBook(req.query);
      if (!book) { res.status(400).json({ error: 'A PDF folder and filename are required.' }); return; }
      try {
        const pages = await ocr.listScanPages(book.folder, book.filename, 'display');
        res.set('Cache-Control', 'no-store').json(pages);
      } catch (error) {
        const code = (error as { status?: number }).status === 404 ? 404 : 500;
        res.status(code).json({ error: 'Could not load page OCR status.' });
      }
    });
    router.post('/scan', async (req, res, next) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const book = scanBook(body);
      const { startPage, priorityPage } = body;
      if (priorityPage !== undefined && (startPage !== 1 || typeof priorityPage !== 'number' ||
        !Number.isSafeInteger(priorityPage) || priorityPage < 1)) {
        res.status(400).json({ error: 'A full scan requires a valid priority page.' });
        return;
      }
      if (!book || typeof startPage !== 'number' || !Number.isSafeInteger(startPage) || startPage < 1) {
        res.status(400).json({ error: 'A PDF folder, filename and 1-based start page are required.' });
        return;
      }
      try {
        const job = await write(req, book, async () => priorityPage === undefined
          ? scan.start(book.folder, book.filename, startPage)
          : scan.startMissing(book.folder, book.filename, priorityPage));
        res.status(202).json({ job });
      } catch (error) { if (!sendPageRevisionError(res, error)) next(error); }
    });
    router.post('/scan/cancel', async (req, res, next) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const book = scanBook(body);
      if (!book || typeof body.id !== 'string') { res.status(400).json({ error: 'A PDF folder, filename and scan ID are required.' }); return; }
      try { res.json({ job: await scan.cancel(book.folder, book.filename, body.id) }); }
      catch (error) { next(error); }
    });
  }
  // see packages/pdfit/docs/api.md#ocr-local-runtime
  const handlePage = (mode: 'cached' | 'text-layer' | 'scan') => async (req: Request, res: Response) => {
    const cacheOnly = mode === 'cached';
    const input = (cacheOnly ? req.query : req.body ?? {}) as Record<string, unknown>;
    const folder = typeof input.folder === 'string' ? input.folder : null;
    const filename = typeof input.filename === 'string' && input.filename && input.filename.length <= 500 ? input.filename : null;
    const pageIndex = cacheOnly && typeof input.pageIndex === 'string' && /^\d+$/.test(input.pageIndex)
      ? Number(input.pageIndex)
      : input.pageIndex;
    if (mode !== 'scan') res.set('Cache-Control', 'no-store');
    if (folder === null || !filename || typeof pageIndex !== 'number' || !Number.isSafeInteger(pageIndex) || pageIndex < 0) {
      res.status(400).json({ error: 'folder, filename and a 0-based integer pageIndex are required.' });
      return;
    }
    const progress = createAiProgressResponse(req, res);
    // An accepted OCR scan can finish caching even if its narration listener leaves.
    try {
      const book = { folder, filename };
      let result;
      if (cacheOnly) {
        const read = () => ocr.getCachedPage(folder, filename, pageIndex);
        if (req.get(PDF_PAGE_REVISION_HEADER)) result = await write(req, book, read);
        else {
          await edits?.ready(book);
          result = await read();
        }
      } else if (mode === 'text-layer') {
        result = await ocr.loadPageTextLayer(folder, filename, pageIndex, (work) => write(req, book, work));
      } else {
        result = await ocr.recognizePage(folder, filename, pageIndex, progress.report,
          (work) => write(req, book, work), input.refreshEmpty === true ? 'empty' : false);
      }
      if (result) progress.send(200, result);
      else res.status(204).end();
    } catch (error) {
      if (res.destroyed) return;
      const status = (error as { status?: number }).status;
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof LibraryOfflineError) {
        if (!res.headersSent) res.set('Retry-After', error.volumeFailure === 'busy' ? '1' : String(LIBRARY_VOLUME_COOLDOWN_MS / 1000));
        console.warn(`[ocr] page ${pageIndex + 1} ${mode} storage unavailable (${error.volumeFailure})`);
        progress.send(503, { code: error.code, error: message });
        return;
      }
      const code = status === 409 || (error instanceof PdfPageEditError && error.code === 'conflict') ? 409
        : status === 404 || (error instanceof PdfPageEditError && error.code === 'missing') ? 404 : /outside 1\.\./.test(message) ? 400 : 502;
      // Without this line a failed read leaves only `ERROR POST /page 502` in the log,
      // which does not say whether the runtime or a gateway in front of it answered.
      if (code === 502) console.log(`[ocr] page ${pageIndex} of ${folder}/${filename} ${mode} failed: ${message}`);
      progress.send(code, { error: message });
    }
  };
  router.get(PAGE_OCR_PATH, handlePage('cached'));
  router.post(PAGE_OCR_TEXT_LAYER_PATH, handlePage('text-layer'));
  router.post(PAGE_OCR_PATH, handlePage('scan'));
  router.delete(PAGE_OCR_PATH, async (req, res, next) => {
    const input = parsePageSpeechRequest(req.body);
    if (!input) { res.status(400).json({ error: 'A PDF, page index and current revision are required.' }); return; }
    try {
      await write(req, input, () => ocr.deletePageText(input.folder, input.filename, input.pageIndex, input.revision));
      res.set('Cache-Control', 'no-store').status(204).end();
    } catch (error) {
      if (sendPageRevisionError(res, error)) return;
      const status = (error as { status?: number }).status;
      if (status === 404 || status === 409) res.status(status).json({ error: 'The saved page text has changed.' });
      else next(error);
    }
  });
  router[PAGE_OCR_WRITE_ROUTE.method](PAGE_OCR_WRITE_ROUTE.path, async (req, res) => {
    const input = parsePageOcrWriteRequest(req.body);
    if (!input) {
      res.status(400).json({ error: 'A PDF, page index, revision and valid page OCR update are required.' });
      return;
    }
    const { folder, filename, pageIndex } = input;
    try {
      const result = await write(req, input, () => input.source === 'blank'
        ? ocr.markPageBlank(folder, filename, pageIndex, input.revision)
        : ocr.savePageText(folder, filename, pageIndex, input.revision, input.text));
      res.set('Cache-Control', 'no-store').json(result);
    } catch (error) {
      if (sendPageRevisionError(res, error)) return;
      const status = (error as { status?: number }).status;
      if (status === 400 || status === 404 || status === 409) {
        const message = status === 409 ? 'The saved page text has changed.'
          : status === 404 ? 'File not found.' : 'The page is outside the PDF.';
        res.status(status).json({ error: message });
        return;
      }
      console.error('[ocr] Could not save page text:', error);
      res.status(500).json({ error: 'Could not save page text.' });
    }
  });
  return router;
}
