import { createHash, randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, rename, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { PDF_PAGE_EDIT_MAX_BYTES } from '../../common/protocol/pdf-page-edit/index.js';
import { UPLOAD_STAGING_PREFIX } from '../services/filesystem.js';
import type { LibraryVolumeGuard } from '../services/libraryVolume.js';
import { PdfPageEditError } from './editPdfPage.js';

export function localPdfRevision(stat: BigIntStats): string {
  return createHash('sha256').update(`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`).digest('hex');
}

function requireFile(stat: BigIntStats): void {
  if (!stat.isFile()) throw new PdfPageEditError('missing');
}

export async function localPdfStat(volume: LibraryVolumeGuard, source: string): Promise<BigIntStats> {
  const stat = await volume.run(async () => {
    if (!(await lstat(path.dirname(source))).isDirectory()) throw new PdfPageEditError('missing');
    return lstat(source, { bigint: true });
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new PdfPageEditError('missing');
    throw error;
  });
  requireFile(stat);
  return stat;
}

export async function openLocalPdfVersion(volume: LibraryVolumeGuard, source: string, expected: string) {
  const stat = await localPdfStat(volume, source);
  if (localPdfRevision(stat) !== expected) throw new PdfPageEditError('conflict');
  let opening: Promise<Awaited<ReturnType<typeof open>>> | undefined;
  try {
    return await volume.run(async () => {
      const handle = await (opening = open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)));
      const opened = await handle.stat({ bigint: true });
      requireFile(opened);
      if (localPdfRevision(opened) !== expected) throw new PdfPageEditError('conflict');
      return { handle, stat: opened };
    });
  } catch (error) {
    void opening?.then((handle) => handle.close()).catch(() => undefined);
    throw error;
  }
}

export async function readLocalPdf(volume: LibraryVolumeGuard, source: string, expected: string) {
  const { handle, stat } = await openLocalPdfVersion(volume, source, expected);
  try {
    if (stat.size > PDF_PAGE_EDIT_MAX_BYTES) throw new PdfPageEditError('too-large');
    const bytes = Buffer.allocUnsafeSlow(Number(stat.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await volume.run(() => handle.read(bytes, offset, bytes.length - offset, offset));
      if (!bytesRead) throw new PdfPageEditError('conflict');
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

export async function replaceLocalPdf<T>(volume: LibraryVolumeGuard, source: string, expected: string, bytes: Uint8Array,
  persist: (original: BigIntStats, staged: string, publish: () => Promise<BigIntStats>) => Promise<T>): Promise<T> {
  const original = await localPdfStat(volume, source);
  if (localPdfRevision(original) !== expected) throw new PdfPageEditError('conflict');
  const staged = path.join(path.dirname(source), `${UPLOAD_STAGING_PREFIX}${randomUUID()}.part`);
  let writing: Promise<BigIntStats> | undefined;
  let publishing: Promise<void> | undefined;
  try {
    await volume.run(() => writing = (async () => {
      const handle = await open(staged, 'wx', Number(original.mode & 0o777n));
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      const oldTime = Number(original.mtimeNs) / 1e6;
      const freshTime = new Date(Math.max(Date.now(), Math.ceil(oldTime) + 2));
      await utimes(staged, freshTime, freshTime);
      const recorded = await lstat(staged, { bigint: true });
      if (recorded.mtimeMs <= original.mtimeMs) {
        const coarseTime = new Date(Math.max(Date.now(), Math.ceil(oldTime) + 2000));
        await utimes(staged, coarseTime, coarseTime);
      }
      return lstat(staged, { bigint: true });
    })());
    return await persist(original, path.basename(staged), async () => {
      if (localPdfRevision(await localPdfStat(volume, source)) !== expected) throw new PdfPageEditError('conflict');
      try {
        await volume.run(() => publishing = rename(staged, source));
      } catch (error) {
        // If the guard timed out after the rename started, use the actual outcome.
        if (!publishing) throw error;
        await publishing;
      }
      // SMB can report a different inode once the staged file has its final name.
      return localPdfStat(volume, source);
    });
  } finally {
    if (writing && !publishing) {
      void writing.catch(() => undefined).then(() => unlink(staged)).catch(() => undefined);
    } else if (publishing) {
      void publishing.catch(() => unlink(staged)).catch(() => undefined);
    }
  }
}
