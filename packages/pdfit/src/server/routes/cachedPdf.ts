import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Request, Response } from 'express';
import { parsePdfitByteRange } from './remoteFolders.js';
import type { PdfFileCache } from '../services/pdfFileCache.js';

// Only call after authorizing the current representation. ETag takes
// precedence over second-resolution modification dates, including on reload.
export function matchesReadTag(req: Request, tag: string): boolean {
  const condition = req.get('If-None-Match');
  if (!condition) return false;
  if (condition.trim() === '*') return true;
  const opaque = tag.replace(/^W\//, '');
  return (condition.match(/(?:W\/)?"[^"]*"/g) ?? []).some(value => value.replace(/^W\//, '') === opaque);
}

export async function serveCachedPdf(req: Request, res: Response, cache: PdfFileCache,
  key: string, source: string, handle: FileHandle, stat: BigIntStats, isCurrent: () => boolean, filename: string, catalogTag?: string): Promise<boolean> {
  const revisioned = typeof req.query.pageEditRevision === 'string';
  const download = !revisioned && req.query.download === '1';
  const size = Number(stat.size);
  const rangeHeader = req.get('Range');
  const identity = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
  const tag = catalogTag ?? 'W/"' + createHash('sha256').update(identity).digest('base64url') + '"';
  const modified = new Date(Number(stat.mtimeNs / 1_000_000n)).toUTCString();
  const ifRange = req.get('If-Range');

  let range: { start: number; end: number } | undefined;
  let unsatisfiable = false;
  if (revisioned && rangeHeader && !ifRange) {
    range = parsePdfitByteRange(rangeHeader, size) ?? undefined;
    unsatisfiable = !range;
  } else if (rangeHeader && /^ *bytes=/i.test(rangeHeader) &&
    (!ifRange || modified === ifRange)) {
    const ranges = req.range(size, { combine: true });
    if (ranges === -1) unsatisfiable = true;
    if (Array.isArray(ranges) && ranges.length === 1) range = ranges[0];
  }

  if (!isCurrent()) return false;
  res.set('Accept-Ranges', 'bytes');
  res.set({ ETag: tag, 'Cache-Control': 'private, no-cache' });
  const ifMatch = req.get('If-Match');
  const unmodified = req.get('If-Unmodified-Since');
  if (ifMatch ? ifMatch !== '*' : unmodified && Date.parse(modified) > Date.parse(unmodified)) {
    res.status(412).set('Cache-Control', 'no-store').end();
    return true;
  }
  if (matchesReadTag(req, tag)) {
    res.status(304).end();
    return true;
  }
  if (download) {
    res.attachment(filename).type('application/octet-stream');
    res.set('X-Content-Type-Options', 'nosniff');
  } else res.type('application/pdf');

  if (unsatisfiable) {
    res.status(416).set('Content-Range', `bytes */${size}`).set('Cache-Control', 'no-store').end();
    return true;
  }
  const cached = req.method !== 'HEAD' && size ? await cache.lookup(key, source, handle, stat) : undefined;
  try {
    if (cached) await handle.close();
    if (!isCurrent()) {
      for (const name of ['Accept-Ranges', 'ETag', 'Last-Modified', 'Cache-Control', 'Content-Type',
        'Content-Disposition', 'X-Content-Type-Options']) res.removeHeader(name);
      return false;
    }
    if (res.destroyed) return true;
    if (range) res.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`).status(206);
    const start = range?.start ?? 0;
    const end = range?.end ?? size - 1;
    res.set('Content-Length', String(end - start + 1));
    if (req.method === 'HEAD' || !size) {
      res.end();
      return true;
    }
    res.set('X-Pdfit-Cache', cached?.tier ?? 'miss');
    if (!cached) cache.schedule(key, source, stat);
    const stream = cached?.tier === 'memory'
      ? Readable.from([cached.bytes.subarray(start, end + 1)])
      : (cached?.handle ?? handle).createReadStream({ start, end, autoClose: false });
    await pipeline(stream, res);
    return true;
  } finally {
    await cached?.release();
  }
}
