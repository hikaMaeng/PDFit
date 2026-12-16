import { createHash, randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath, rename, unlink, utimes, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { PDF_PAGE_EDIT_MAX_BYTES } from '../../common/protocol/pdf-page-edit/index.js';
import { UPLOAD_STAGING_PREFIX } from '../services/filesystem.js';
import type { LibraryVolumeGuard } from '../services/libraryVolume.js';
import type { LibraryPathCheck } from '../services/types.js';
import { PdfPageEditError } from './editPdfPage.js';

export function localPdfRevision(stat: BigIntStats): string {
  return createHash('sha256').update(`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`).digest('hex');
}

// Unedited books use the catalog stamp. PDFit page edits keep their published
// physical revision. Only a reader of actual bytes needs to check file identity.
export function catalogRevision(size: number, modified: number): string {
  return createHash('sha256').update(`book:${size}:${modified}`).digest('hex');
}

function matchesRevision(stat: BigIntStats, expected: string) {
  return localPdfRevision(stat) === expected ||
    catalogRevision(Number(stat.size), new Date(Math.round(Number(stat.mtimeNs) / 1e6)).getTime()) === expected;
}

function requireFile(stat: BigIntStats): void {
  if (!stat.isFile()) throw new PdfPageEditError('missing');
}

async function checkOpenedFile(handle: FileHandle, source: string, check?: LibraryPathCheck): Promise<void> {
  if (!check) return;
  await check(source);
  if (process.platform === 'linux') await check(await realpath('/proc/self/fd/' + handle.fd));
}

async function openRegularPdf(source: string, check?: LibraryPathCheck) {
  await check?.(source);
  if (!(await lstat(path.dirname(source))).isDirectory()) throw new PdfPageEditError('missing');
  requireFile(await lstat(source, { bigint: true }));
  const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    // Opening the file refreshes CIFS attributes that lstat can still return from its cache.
    await checkOpenedFile(handle, source, check);
    const stat = await handle.stat({ bigint: true });
    requireFile(stat);
    return { handle, stat };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function openedPdfStat(source: string, check?: LibraryPathCheck) {
  const { handle, stat } = await openRegularPdf(source, check);
  await handle.close();
  return stat;
}

function mapLocalError(error: NodeJS.ErrnoException): never {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'ELOOP') throw new PdfPageEditError('missing');
  throw error;
}

export function localPdfStat(volume: LibraryVolumeGuard, source: string, check?: LibraryPathCheck): Promise<BigIntStats> {
  return volume.run(() => openedPdfStat(source, check)).catch(mapLocalError);
}

export async function openLocalPdfVersion(volume: LibraryVolumeGuard, source: string, expected?: string, check?: LibraryPathCheck) {
  let opening: ReturnType<typeof openRegularPdf> | undefined;
  try {
    const opened = await volume.run(() => opening = openRegularPdf(source, check));
    if (expected !== undefined && !matchesRevision(opened.stat, expected)) throw new PdfPageEditError('conflict');
    return opened;
  } catch (error) {
    void opening?.then(({ handle }) => handle.close()).catch(() => undefined);
    return mapLocalError(error as NodeJS.ErrnoException);
  }
}

export async function readLocalPdf(volume: LibraryVolumeGuard, source: string, expected: string, check?: LibraryPathCheck) {
  const { handle, stat } = await openLocalPdfVersion(volume, source, expected, check);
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
  persist: (original: BigIntStats, staged: string, publish: () => Promise<BigIntStats>) => Promise<T>, check?: LibraryPathCheck): Promise<T> {
  const original = await localPdfStat(volume, source, check);
  if (!matchesRevision(original, expected)) throw new PdfPageEditError('conflict');
  const staged = path.join(path.dirname(source), `${UPLOAD_STAGING_PREFIX}${randomUUID()}.part`);
  let writing: Promise<BigIntStats> | undefined;
  let publishing: Promise<void> | undefined;
  try {
    await volume.run(() => writing = (async () => {
      await check?.(staged, true);
      const handle = await open(staged, 'wx', Number(original.mode & 0o777n));
      try {
        await checkOpenedFile(handle, staged, check);
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      let recorded = await openedPdfStat(staged, check);
      if (recorded.mtimeMs <= original.mtimeMs) {
        // Some SMB servers round file times to whole seconds. Advance the staged
        // time only when the storage server reports the old cache generation.
        const distinctTime = new Date(Math.max(Date.now(), Number(original.mtimeMs) + 2000));
        await utimes(staged, distinctTime, distinctTime);
        recorded = await openedPdfStat(staged, check);
        if (recorded.mtimeMs <= original.mtimeMs) throw new Error('Could not advance the PDF modification time.');
      }
      return recorded;
    })());
    return await persist(original, path.basename(staged), async () => {
      if (localPdfRevision(await localPdfStat(volume, source, check)) !== localPdfRevision(original)) throw new PdfPageEditError('conflict');
      try {
        await volume.run(async () => {
          await check?.(staged);
          await check?.(source);
          await (publishing = rename(staged, source));
        });
      } catch (error) {
        // If the guard timed out after the rename started, use the actual outcome.
        if (!publishing) throw error;
        await publishing;
      }
      // SMB can report a different inode once the staged file has its final name.
      return localPdfStat(volume, source, check);
    });
  } finally {
    const clean = async () => {
      await check?.(staged, true);
      await unlink(staged);
    };
    if (writing && !publishing) {
      void writing.catch(() => undefined).then(clean).catch(() => undefined);
    } else if (publishing) {
      void publishing.catch(clean).catch(() => undefined);
    }
  }
}
