import type { Request, Response } from 'express';

// Only these authenticated representations may enter a private browser cache.
// Session, settings, error responses and streaming endpoints stay no-store.
const libraryRead = /^\/api\/(?:folders(?:\/recent-books|\/[^/]+\/files(?:\/[^/]+(?:\/thumbnail)?)?)?|(?:viewer-state|outlines)\/[^/]+\/[^/]+|covers|tags(?:\/.*)?|tag-folders|favorites(?:\/.*)?|book-sharing(?:\/books\/[^/]+(?:\/pdf)?)?|drive\/mounts\/[^/]+\/(?:pdf\/[^/]+|books\/[^/]+\/cover))\/?$/i;

export function protectAccountCache(req: Request, res: Response) {
  const eligible = (req.method === 'GET' || req.method === 'HEAD') && libraryRead.test(req.path);
  const set = res.setHeader.bind(res);
  const writeHead = res.writeHead.bind(res);
  res.writeHead = ((status: number, ...args: unknown[]) => {
    if (status >= 400) {
      res.removeHeader('ETag');
      set('Cache-Control', 'private, no-store');
    }
    return Reflect.apply(writeHead, res, [status, ...args]);
  }) as Response['writeHead'];
  set('Cache-Control', 'private, no-store');
  if (eligible) {
    res.vary('Cookie');
    res.vary('X-Pdfit-Account');
  }
  // Express sets JSON validators while sending the body. sendFile sets its
  // validator after stat. Neither may turn a private response into public data.
  res.setHeader = (name, value) => {
    const lower = name.toLowerCase();
    if (lower !== 'cache-control') set(name, value);
    if (lower === 'cache-control' || lower === 'etag') {
      const validated = eligible && res.hasHeader('ETag') &&
        (res.statusCode === 200 || res.statusCode === 206 || res.statusCode === 304);
      set('Cache-Control', validated ? 'private, no-cache, must-revalidate' : 'private, no-store');
    }
    return res;
  };
}
