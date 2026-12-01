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

async function openRegularPdf(source: string) {
  if (!(await lstat(path.dirname(source))).isDirectory()) throw new PdfPageEditError('missing');
  requireFile(await lstat(source, { bigint: true }));
  const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    // Opening the file refreshes CIFS attributes that lstat can still return from its cache.
    const stat = await handle.stat({ bigint: true });
    requireFile(stat);
    return { handle, stat };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function openedPdfStat(source: string) {
  const { handle, stat } = await openRegularPdf(source);
  await handle.close();
  return stat;
}

function mapLocalError(error: NodeJS.ErrnoException): never {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'ELOOP') throw new PdfPageEditError('missing');
  throw error;
}

export function localPdfStat(volume: LibraryVolumeGuard, source: string): Promise<BigIntStats> {
  return volume.run(() => openedPdfStat(source)).catch(mapLocalError);
}

export async function openLocalPdfVersion(volume: LibraryVolumeGuard, source: string, expected?: string) {
  let opening: ReturnType<typeof openRegularPdf> | undefined;
  try {
    const opened = await volume.run(() => opening = openRegularPdf(source));
    if (expected !== undefined && localPdfRevision(opened.stat) !== expected) throw new PdfPageEditError('conflict');
    return opened;
  } catch (error) {
    void opening?.then(({ handle }) => handle.close()).catch(() => undefined);
    return mapLocalError(error as NodeJS.ErrnoException);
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
      let recorded = await openedPdfStat(staged);
      if (recorded.mtimeMs <= original.mtimeMs) {
        // Some SMB servers round file times to whole seconds. Advance the staged
        // time only when the storage server reports the old cache generation.
        const distinctTime = new Date(Math.max(Date.now(), Number(original.mtimeMs) + 2000));
        await utimes(staged, distinctTime, distinctTime);
        recorded = await openedPdfStat(staged);
        if (recorded.mtimeMs <= original.mtimeMs) throw new Error('Could not advance the PDF modification time.');
      }
      return recorded;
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
