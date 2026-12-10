import { createHash, timingSafeEqual } from 'node:crypto';
import { json, Router, type RequestHandler } from 'express';

const hash = (value: string) => createHash('sha256').update(value).digest();

export function createComicAiRelayRouter(token: string | undefined, relay: RequestHandler) {
  const router = Router({ caseSensitive: true, strict: true });
  const tokenHash = token ? hash('Bearer ' + token) : null;
  router.post(['/chat/completions', '/images'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!tokenHash || !timingSafeEqual(tokenHash, hash(req.get('authorization') ?? ''))) {
      res.sendStatus(401);
      return;
    }
    next();
  }, json({ limit: '20mb' }), relay);
  return router;
}
