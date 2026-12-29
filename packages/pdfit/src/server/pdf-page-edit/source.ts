import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { LibraryVolumeGuard } from '../services/libraryVolume.js';
import type { FilesystemService } from '../services/types.js';
import { PdfPageEditError } from './editPdfPage.js';
import { localPdfRevision, openLocalPdfVersion } from './localFile.js';

// A viewer revision is an opaque catalog token. A file identity is only valid
// for the local filesystem. Only the digest can identify bytes across hosts.
export interface ReaderSource {
  revision: string;
  alias?: string;
  fileRevision: string;
  digest?: string;
  verifiedIdentity?: string;
  physicalRevision?: string;
}

export function fileIdentity(stat: BigIntStats) {
  return localPdfRevision(stat) + ':' + stat.ctimeNs;
}

export function checkViewerRevision(current: Pick<ReaderSource, 'revision' | 'alias'>, requested?: string) {
  if (requested !== undefined && requested !== current.revision && requested !== current.alias) {
    throw new PdfPageEditError('conflict');
  }
}

export async function pdfDigest(volume: LibraryVolumeGuard, handle: FileHandle, stat: BigIntStats) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const size = Number(stat.size);
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await volume.run(() => handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset));
    if (!bytesRead) throw new PdfPageEditError('conflict');
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  if (fileIdentity(await volume.run(() => handle.stat({ bigint: true }))) !== fileIdentity(stat)) {
    throw new PdfPageEditError('conflict');
  }
  return hash.digest('hex');
}

// Cache only successful comparisons. Never retain an open file or share a
// verification across accounts, paths or changes to the local descriptor.
const verified = new WeakMap<FilesystemService, Map<string, string>>();

export async function openReaderPdf(filesystem: FilesystemService, path: string,
  current: ReaderSource | undefined, requested?: string, timeoutMs?: number) {
  if (current) checkViewerRevision(current, requested);
  const { volume, checkLocalPath } = filesystem;
  const expected = current ? current.physicalRevision ?? current.fileRevision : requested;
  const opened = await openLocalPdfVersion(volume, path, expected, checkLocalPath, timeoutMs);
  try {
    if (current?.digest) {
      const identity = fileIdentity(opened.stat);
      const key = identity + ':' + current.digest;
      const cache = verified.get(filesystem) ?? new Map<string, string>();
      if (current.verifiedIdentity !== identity && cache.get(path) !== key) {
        if (await pdfDigest(volume, opened.handle, opened.stat) !== current.digest) throw new PdfPageEditError('conflict');
        if (cache.size >= 256) cache.delete(cache.keys().next().value!);
        cache.set(path, key);
        verified.set(filesystem, cache);
      }
    }
    return opened;
  } catch (error) {
    await opened.handle.close();
    throw error;
  }
}
