import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { Request, Response } from 'express';
import { parsePdfitByteRange } from './byteRange.js';

// Only call after authorizing the current representation. ETag takes
// precedence over second-resolution modification dates, including on reload.
export function matchesReadTag(req: Request, tag: string): boolean {
  const condition = req.get('If-None-Match');
  if (!condition) return false;
  if (condition.trim() === '*') return true;
  const opaque = tag.replace(/^W\//, '');
  return (condition.match(/(?:W\/)?"[^"]*"/g) ?? []).some(value => value.replace(/^W\//, '') === opaque);
}

export async function servePdf(req: Request, res: Response, handle: FileHandle, stat: BigIntStats, filename: string) {
  const revisioned = typeof req.query.pageEditRevision === 'string';
  const download = !revisioned && req.query.download === '1';
  const size = Number(stat.size);
  const rangeHeader = req.get('Range');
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

  res.set({ 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store' });
  const ifMatch = req.get('If-Match');
  const unmodified = req.get('If-Unmodified-Since');
  if (ifMatch ? ifMatch !== '*' : unmodified && Date.parse(modified) > Date.parse(unmodified)) {
    res.status(412).set('Cache-Control', 'no-store').end();
    return;
  }
  if (download) {
    res.attachment(filename).type('application/octet-stream');
    res.set('X-Content-Type-Options', 'nosniff');
  } else res.type('application/pdf');

  if (unsatisfiable) {
    res.status(416).set('Content-Range', `bytes */${size}`).set('Cache-Control', 'no-store').end();
    return;
  }
  if (res.destroyed) return;
  if (range) res.set('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + size).status(206);
  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  res.set('Content-Length', String(end - start + 1));
  if (req.method === 'HEAD' || !size) { res.end(); return; }
  await pipeline(handle.createReadStream({ start, end, autoClose: false }), res);
}
