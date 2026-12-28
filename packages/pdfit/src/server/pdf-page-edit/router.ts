import multer from 'multer';
import type { Request, Response, Router } from 'express';
import { PDF_PAGE_EDIT_STREAM, PDF_PAGE_IMAGE_MAX_BYTES, isPdfPageInsertion, type PdfPageEditErrorCode, type PdfPageEditProgress, type PdfPageEditVersion } from '../../common/protocol/pdf-page-edit/index.js';
import { PdfPageEditError } from './editPdfPage.js';
import type { PdfPageEditInput } from './editPdfPage.worker.js';

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: PDF_PAGE_IMAGE_MAX_BYTES, files: 1, fields: 3, fieldSize: 256 },
}).single('image');

const errorStatuses: Record<PdfPageEditErrorCode, number> = {
  conflict: 409, invalid: 400, image: 422, 'too-large': 413, unsupported: 422, busy: 429, missing: 404, 'last-page': 422, 'chunk-pending': 423,
};

export function mountPdfPageEdit(
  router: Router,
  route: string,
  resolve: (req: Request) => {
    version(): Promise<PdfPageEditVersion>;
    save(revision: string, input: PdfPageEditInput, progress?: PdfPageEditProgress): Promise<string>;
  },
  fail: (res: Response, error: unknown) => void,
) {
  const report = (res: Response, error: unknown) => {
    if (error instanceof PdfPageEditError) res.status(errorStatuses[error.code]).json({ code: error.code });
    else fail(res, error);
  };
  router.get(route, async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store').json(await resolve(req).version());
    } catch (error) {
      report(res, error);
    }
  });
  router.patch(route, (req, res, next) => {
    const origin = req.get('Origin');
    if (origin && !['http://', 'https://'].some((scheme) => origin === `${scheme}${req.get('Host')}`)) {
      res.status(403).end();
      return;
    }
    if (!req.is('multipart/form-data')) { report(res, new PdfPageEditError('invalid')); return; }
    imageUpload(req, res, (error: unknown) => {
      if (error) report(res, new PdfPageEditError(error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE' ? 'too-large' : 'invalid'));
      else next();
    });
  }, async (req, res) => {
    try {
      const { revision, operation, page } = req.body;
      const image = req.file?.buffer;
      const pageNumber = Number(page);
      if (typeof revision !== 'string' || !/^[\w-]{1,200}$/.test(revision) ||
        typeof page !== 'string' || !/^\d+$/.test(page) || !Number.isSafeInteger(pageNumber) || pageNumber < 1 ||
        (operation !== 'left' && operation !== 'right' && operation !== 'replace' && operation !== 'delete' &&
          operation !== 'insert-before' && operation !== 'insert-after') ||
        (operation === 'replace' && !image) || (image && operation !== 'replace' && !isPdfPageInsertion(operation))) {
        throw new PdfPageEditError('invalid');
      }
      const editor = resolve(req);
      const input = { page: pageNumber, operation, image };
      if (req.get('Accept') !== PDF_PAGE_EDIT_STREAM) {
        res.json({ revision: await editor.save(revision, input) });
        return;
      }
      const saved = await editor.save(revision, input, (stage) => {
        if (res.destroyed) return;
        if (!res.headersSent) res.set({ 'Content-Type': PDF_PAGE_EDIT_STREAM, 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
        res.write(JSON.stringify({ stage }) + '\n');
      });
      if (res.destroyed) return;
      if (res.headersSent) res.end(JSON.stringify({ revision: saved }) + '\n');
      else res.json({ revision: saved });
    } catch (error) {
      if (res.destroyed) return;
      if (!res.headersSent) return report(res, error);
      if (!(error instanceof PdfPageEditError)) console.error('[page-edit] Save failed:', error);
      res.end(JSON.stringify({ code: error instanceof PdfPageEditError ? error.code : 'failed' }) + '\n');
    }
  });
}
