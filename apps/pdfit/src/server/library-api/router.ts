import express, { Router, type Request, type Response, type ErrorRequestHandler } from 'express';
import { isLibraryFolderPath, isValidPdfFilename, libraryMethods, type LibraryAction } from '@pdfit/pdfit/common/protocol/library-api';
import { AccountScopeUnavailableError, type AccountScopeLease } from '../accounts/registry.js';
import { activeToken, readBearer } from './tokens.js';

interface LibraryAccess {
  secret: string;
  acquire(accountId: string): Promise<AccountScopeLease>;
  open(accountId: string, tokenId: string, res: Response): Promise<Router | undefined>;
}

function validInput(action: LibraryAction, req: Request) {
  const { folder, filename, tag } = req.params;
  const pdf = (v: unknown) => typeof v === 'string' && isValidPdfFilename(v);
  if ((folder !== undefined && !isLibraryFolderPath(folder)) || (filename !== undefined && !pdf(filename))) return false;
  if (req.body?.driveFileId !== undefined || req.query.driveFileId !== undefined) return false;
  switch (action) {
    case 'move': return isLibraryFolderPath(req.body?.fromFolder) && isLibraryFolderPath(req.body?.toFolder) && pdf(req.body?.filename);
    case 'cover':
    case 'reset': return isLibraryFolderPath(req.query.folder) && pdf(req.query.filename);
    case 'add': return typeof req.body?.tag === 'string' && !!req.body.tag.trim() && !req.body.tag.includes('\0');
    case 'remove': return !!tag.trim() && !tag.includes('\0');
    default: return true;
  }
}

function unauthorized(res: Response) {
  res.set('WWW-Authenticate', 'Bearer').status(401).json({ error: 'INVALID_TOKEN' });
}

export function libraryRouter(access: LibraryAccess) {
  const router = Router({ caseSensitive: true, strict: true });
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  const json = express.json({ limit: '64kb' });
  for (const [action, method, path] of libraryMethods) {
    router[method](path, (req: Request, res: Response, next: express.NextFunction) => {
      if (req.method !== method.toUpperCase()) { res.sendStatus(405); return; }
      const bearer = readBearer(access.secret, req.get('authorization'));
      if (!bearer) { unauthorized(res); return; }
      if ((req.get('X-Pdfit-Account') ?? bearer.accountId) !== bearer.accountId ||
          (req.query.pdfitAccount !== undefined && req.query.pdfitAccount !== bearer.accountId)) {
        res.sendStatus(403); return;
      }
      void (async () => {
        const lease = await access.acquire(bearer.accountId);
        let tokenId;
        try {
          tokenId = await activeToken(lease.scope.pool, bearer.hash);
          if (!tokenId) { unauthorized(res); return; }
          if (action === 'tags' || action === 'add' || action === 'remove') {
            if (!isLibraryFolderPath(req.params.folder) || !isValidPdfFilename(req.params.filename)) {
              res.sendStatus(400); return;
            }
            const book = await lease.scope.pool.query('SELECT 1 FROM books WHERE folder=$1 AND filename=$2 AND available',
              [req.params.folder, req.params.filename]);
            if (!book.rowCount) { res.sendStatus(404); return; }
          }
        } finally { lease.release(); }
        const workspace = await access.open(bearer.accountId, tokenId, res);
        if (!workspace || res.destroyed) return;
        json(req, res, error => {
          if (error) { next(error); return; }
          if (!validInput(action, req)) { res.sendStatus(400); return; }
          // Preserve encoded folder separators and the original multipart stream.
          // All actual mutations (including shared copies) belong to the UI router.
          delete req.headers.authorization;
          delete req.headers.cookie;
          res.locals.libraryApi = true;
          req.url = '/api' + req.url;
          workspace(req, res, next);
        });
      })().catch(next);
    });
  }
  router.use((_req, res) => { res.sendStatus(404); });
  const fail: ErrorRequestHandler = (error, _req, res, _next) => {
    if (res.headersSent) { res.destroy(); return; }
    if (error instanceof AccountScopeUnavailableError && error.code === 'NOT_READY') { unauthorized(res); return; }
    res.sendStatus(error.status === 413 ? 413 : error.status === 400 || error.name === 'MulterError' ? 400 : 503);
  };
  router.use(fail);
  return router;
}
