import { createHash, randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { open, realpath, rename, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { localPdfRevision } from '@pdfit/pdfit/server';

interface LibraryDisk {
  volume: { run<T>(operation: () => Promise<T>): Promise<T> };
  checkLocalPath?(target: string): Promise<void>;
}

export class BookSharingError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export const sharedPdfPath = (root: string, digest: string) => path.join(root, digest + '.pdf');

export const pdfShareStamp = (stat: BigIntStats) => localPdfRevision(stat) + ':' + stat.ctimeNs;

export async function fingerprintPdf(
  filesystem: LibraryDisk, source: string, signal: AbortSignal, root?: string,
): Promise<{ digest: string; size: number; stamp: string; stage?: string }> {
  const stage = root ? path.join(root, randomUUID() + '.part') : undefined;
  let input: FileHandle | undefined;
  let output: FileHandle | undefined;
  let complete = false;
  try {
    let abandoned = false;
    input = await filesystem.volume.run(async () => {
      await filesystem.checkLocalPath?.(source);
      const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      if (abandoned || signal.aborted) {
        await handle.close();
        throw signal.reason ?? new Error('PDF open abandoned.');
      }
      return handle;
    }).catch((error: NodeJS.ErrnoException) => {
      abandoned = true;
      if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code ?? '')) throw new BookSharingError(404, 'BOOK_UNAVAILABLE');
      throw error;
    });
    const before = await filesystem.volume.run(async () => {
      if (process.platform === 'linux' && filesystem.checkLocalPath) {
        await filesystem.checkLocalPath(await realpath('/proc/self/fd/' + input!.fd));
      }
      return input!.stat({ bigint: true });
    });
    if (!before.isFile() || before.size === 0n) throw new BookSharingError(422, 'INVALID_PDF');
    if (stage) output = await open(stage, 'wx', 0o640);
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let size = 0;
    while (BigInt(size) < before.size) {
      signal.throwIfAborted();
      const length = Math.min(buffer.length, Number(before.size - BigInt(size)));
      const { bytesRead } = await filesystem.volume.run(() => input!.read(buffer, 0, length, size));
      if (!bytesRead) break;
      if (size === 0 && !buffer.subarray(0, Math.min(1024, bytesRead)).includes('%PDF-')) {
        throw new BookSharingError(422, 'INVALID_PDF');
      }
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      if (output) await output.writeFile(chunk);
      size += bytesRead;
    }
    const after = await filesystem.volume.run(() => input!.stat({ bigint: true }));
    if (BigInt(size) !== before.size || before.size !== after.size ||
        before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new BookSharingError(409, 'SOURCE_CHANGED');
    }
    signal.throwIfAborted();
    await output?.sync();
    complete = true;
    return { digest: hash.digest('hex'), size, stamp: pdfShareStamp(after), stage };
  } finally {
    try {
      await output?.close();
      // A timed-out I/O can still own the file handle. Avoid waiting on it in the HTTP request.
      void input?.close().catch(() => undefined);
    } finally {
      if (stage && !complete) await removeStagedPdf(stage);
    }
  }
}

export async function publishStagedPdf(stage: string, root: string, digest: string) {
  // Stages and objects share a volume. Concurrent writers for the digest carry identical bytes.
  await rename(stage, sharedPdfPath(root, digest));
}

export async function removeStagedPdf(stage: string) {
  await unlink(stage).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}
