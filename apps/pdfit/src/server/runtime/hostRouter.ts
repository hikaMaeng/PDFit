import type { RequestListener } from 'node:http';
import { pathToFileURL } from 'node:url';

/** Dispatch before Express sees cookies, auth routes or the SPA fallback. */
export function routeHosts(pdfit: RequestListener, drive: RequestListener, origin: string,
  pdfitHosts: ReadonlyMap<string, string>): RequestListener {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin || url.port || pdfitHosts.has(url.host)) {
    throw new Error('Drive requires a separate HTTPS origin.');
  }
  return (req, res) => {
    const host = req.headers.host?.toLowerCase();
    if (host === url.host || host === url.host + ':443') return drive(req, res);
    if (host && (pdfitHosts.has(host) ||
        (/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) && req.url === '/health'))) return pdfit(req, res);
    res.writeHead(421).end();
  };
}

export async function loadDriveHost(file: string, pdfit: RequestListener, hosts: ReadonlyMap<string, string>) {
  const { createDriveHost } = await import(pathToFileURL(file).href);
  const { handler, origin } = await createDriveHost();
  if (typeof handler !== 'function' || typeof origin !== 'string') throw new Error('Invalid Drive host module.');
  return routeHosts(pdfit, handler, origin, hosts);
}
