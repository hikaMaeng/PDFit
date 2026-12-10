import { createHash, randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { mkdir, open, rename, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { openLocalPdfVersion } from '../pdf-page-edit/localFile.js';
import type { LibraryVolumeGuard } from './libraryVolume.js';
import type { LibraryPathCheck } from './types.js';
import type { WorkspaceMemoryCache } from './workspaceMemoryCache.js';

const MiB = 1024 * 1024;
const DISK_BOOKS = 20;
const MEMORY_BOOKS = 2;
const CHUNK_BYTES = MiB;

function identity(stat: BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`;
}

function version(stat: BigIntStats): string {
  return `${identity(stat)}:${stat.ctimeNs}`;
}

interface MemoryCopy {
  bytes: Buffer;
  readers: number;
  cached: boolean;
}

interface Entry {
  key: string;
  file: string;
  stat: BigIntStats;
  size: number;
  digest: string;
  moved: boolean;
  verification?: { stamp: string; promise: Promise<string> };
  diskReaders: number;
  unlinked: boolean;
}

interface Job {
  key: string;
  source: string;
  stat: BigIntStats;
  cancelled?: boolean;
}

export type PdfCacheRead =
  | { tier: 'memory'; bytes: Buffer; release(): Promise<void> }
  | { tier: 'disk'; handle: FileHandle; release(): Promise<void> };

async function readPdf(volume: LibraryVolumeGuard, handle: FileHandle, stat: BigIntStats,
  consume?: (bytes: Buffer) => Promise<void>, cancelled?: () => boolean): Promise<string> {
  const hash = createHash('sha256');
  const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, Number(stat.size)));
  for (let offset = 0; offset < Number(stat.size);) {
    if (cancelled?.()) throw new Error('Cache fill cancelled');
    const { bytesRead } = await volume.run(() => handle.read(chunk, 0, chunk.length, offset));
    if (!bytesRead) throw new Error('PDF changed during cache read');
    const bytes = chunk.subarray(0, bytesRead);
    hash.update(bytes);
    await consume?.(bytes);
    offset += bytesRead;
  }
  const after = await volume.run(() => handle.stat({ bigint: true }));
  if (version(after) !== version(stat)) throw new Error('PDF changed during cache read');
  return hash.digest('hex');
}

// See apps/pdfit/docs/api.md#local-pdf-cache. The cache owns only its private directory.
export function createPdfFileCache(root: string, volume: LibraryVolumeGuard,
  { memoryLimit = 256 * MiB, diskLimit = 8 * 1024 * MiB, checkSourcePath, memoryCache }:
  { memoryLimit?: number; diskLimit?: number; checkSourcePath?: LibraryPathCheck; memoryCache?: WorkspaceMemoryCache } = {}) {
  const entries = memoryCache?.namespace<string, Entry>('pdf-file-entries') ?? new Map<string, Entry>();
  const memory = memoryCache?.namespace<string, MemoryCopy>('pdf-file-bytes') ?? new Map<string, MemoryCopy>();
  const queue = new Map<string, Job>();
  const reads = new Map<string, Set<{ valid: boolean }>>();
  let diskBytes = 0;
  let memoryBytes = 0;
  let active: Job | undefined;
  let filling: Promise<void> | undefined;
  let promoting: Promise<void> | undefined;
  let nextPromotion: Entry | undefined;
  let closed = false;

  const isCached = (entry: Entry) => !closed && entries.get(entry.key) === entry;
  const touch = (entry: Entry) => {
    entries.delete(entry.key);
    entries.set(entry.key, entry);
  };

  function dropMemory(file: string): void {
    const copy = memory.get(file);
    if (!copy) return;
    memory.delete(file);
    copy.cached = false;
    if (!copy.readers) memoryBytes -= copy.bytes.length;
  }

  async function unlinkFile(file: string): Promise<void> {
    await unlink(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }

  async function evict(entry: Entry): Promise<void> {
    if (!isCached(entry)) return;
    entries.delete(entry.key);
    dropMemory(entry.file);
    try {
      await unlinkFile(entry.file);
      entry.unlinked = true;
      if (!entry.diskReaders) diskBytes -= entry.size;
    } catch (error) {
      console.warn('[pdf-cache] Could not unlink cached PDF:', error);
    }
  }

  function cancel(matches: (key: string) => boolean): void {
    for (const [key, tokens] of reads) {
      if (matches(key)) for (const token of tokens) token.valid = false;
    }
    if (active && matches(active.key)) active.cancelled = true;
    for (const key of queue.keys()) if (matches(key)) queue.delete(key);
  }

  async function invalidateMatching(matches: (key: string) => boolean): Promise<void> {
    cancel(matches);
    await Promise.all([...entries.values()].filter((entry) => matches(entry.key)).map(evict));
  }

  function relocate(from: string, to: string, folder = false): void {
    if (closed || from === to) return;
    const matches = (key: string) => folder ? key.startsWith(from + path.sep) : key === from;
    const target = (key: string) => folder ? key.startsWith(to + path.sep) : key === to;
    cancel((key) => matches(key) || target(key));
    for (const entry of [...entries.values()]) {
      if (!matches(entry.key)) continue;
      const newKey = folder ? path.join(to, path.relative(from, entry.key)) : to;
      const previous = entries.get(newKey);
      if (previous) void evict(previous);
      entries.delete(entry.key);
      entry.key = newKey;
      entry.moved = true;
      entries.set(newKey, entry);
    }
  }

  function promote(entry: Entry): void {
    if (closed || memory.has(entry.file) || entry.size > memoryLimit) return;
    nextPromotion = entry;
    if (promoting) return;
    promoting = (async () => {
      while (nextPromotion) {
        const candidate = nextPromotion;
        nextPromotion = undefined;
        if (!isCached(candidate) || memory.has(candidate.file)) continue;
        for (const older of memory.keys()) {
          if (memory.size < MEMORY_BOOKS && memoryBytes + candidate.size <= memoryLimit) break;
          dropMemory(older);
        }
        if (memoryBytes + candidate.size > memoryLimit) continue;
        memoryBytes += candidate.size;
        let loaded = false;
        candidate.diskReaders++;
        try {
          const file = await open(candidate.file, 'r');
          try {
            const bytes = Buffer.allocUnsafe(candidate.size);
            let offset = 0;
            while (offset < bytes.length) {
              const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
              if (!bytesRead) break;
              offset += bytesRead;
            }
            if (offset === bytes.length && isCached(candidate)) {
              const copy = { bytes, readers: 0, cached: true };
              memory.set(candidate.file, copy);
              loaded = memory.get(candidate.file) === copy;
            }
          } finally { await file.close(); }
        } catch { /* The next request can use disk or the original. */ }
        finally {
          if (--candidate.diskReaders === 0 && candidate.unlinked) diskBytes -= candidate.size;
          if (!loaded) memoryBytes -= candidate.size;
        }
      }
    })().finally(() => { promoting = undefined; });
  }

  async function fill(job: Job): Promise<void> {
    const size = Number(job.stat.size);
    for (const older of entries.values()) {
      if (diskBytes + size <= diskLimit) break;
      await evict(older);
    }
    if (job.cancelled || diskBytes + size > diskLimit) return;
    diskBytes += size;
    const file = path.join(root, randomUUID() + '.pdf');
    const temporary = file + '.part';
    let published = false;
    let registered = false;
    try {
      await mkdir(root, { recursive: true, mode: 0o700 });
      const { handle, stat } = await openLocalPdfVersion(volume, job.source, undefined, checkSourcePath);
      let digest: string;
      try {
        if (version(stat) !== version(job.stat) || job.cancelled) return;
        const target = await open(temporary, 'wx', 0o600);
        try {
          digest = await readPdf(volume, handle, stat, async (bytes) => {
            await target.writeFile(bytes);
          }, () => !!job.cancelled);
        } finally { await target.close(); }
      } finally { await handle.close(); }
      const current = await openLocalPdfVersion(volume, job.source, undefined, checkSourcePath);
      await current.handle.close();
      if (job.cancelled || version(current.stat) !== version(stat)) return;
      await rename(temporary, file);
      published = true;
      if (job.cancelled) return;
      while (entries.size >= DISK_BOOKS) {
        await evict(entries.values().next().value!);
        if (job.cancelled) return;
      }
      const entry = { key: job.key, file, stat, size, digest, moved: job.source !== job.key, diskReaders: 0, unlinked: false };
      entries.set(job.key, entry);
      registered = isCached(entry);
      if (registered) promote(entry);
    } catch (error) {
      if (!job.cancelled) console.warn('[pdf-cache] Could not fill from original:', error);
    } finally {
      if (!registered) {
        try {
          await unlinkFile(published ? file : temporary);
          diskBytes -= size;
        } catch (error) { console.warn('[pdf-cache] Could not clean up incomplete copy:', error); }
      }
    }
  }

  function runQueue(): void {
    if (closed || active) return;
    const job = queue.values().next().value;
    if (!job) return;
    queue.delete(job.key);
    active = job;
    filling = fill(job).finally(() => {
      active = undefined;
      filling = undefined;
      runQueue();
    });
  }

  function schedule(key: string, source: string, stat: BigIntStats): void {
    if (closed || !stat.size || stat.size > BigInt(diskLimit) || entries.has(key)) return;
    if (active?.key === key && !active.cancelled && version(active.stat) === version(stat)) return;
    if (active?.key === key) active.cancelled = true;
    queue.delete(key);
    queue.set(key, { key, source, stat });
    if (queue.size > DISK_BOOKS) queue.delete(queue.keys().next().value!);
    runQueue();
  }

  async function lookup(key: string, sourcePath: string, source: FileHandle, stat: BigIntStats): Promise<PdfCacheRead | undefined> {
    const entry = entries.get(key);
    if (!entry || closed) return;
    const stamp = version(stat);
    if (stamp !== version(entry.stat) || (entry.moved && stat.ino === 0n)) {
      let sameBytes = false;
      // A rename may update ctime or the inode that CIFS reports. Verify the bytes once.
      if (entry.moved && entry.stat.size === stat.size && entry.stat.mtimeNs === stat.mtimeNs) {
        if (entry.verification?.stamp !== stamp) {
          const promise = readPdf(volume, source, stat);
          entry.verification = { stamp, promise };
          void promise.finally(() => {
            if (entry.verification?.promise === promise) entry.verification = undefined;
          }).catch(() => undefined);
        }
        sameBytes = (await entry.verification.promise.catch(() => '')) === entry.digest;
      }
      if (closed || entries.get(key) !== entry) return;
      if (!sameBytes) { await evict(entry); return; }
      entry.stat = stat;
    }
    // The queued move can still be serving its original or staging path.
    if (sourcePath === key) entry.moved = false;
    touch(entry);
    const copy = memory.get(entry.file);
    if (copy) {
      memory.delete(entry.file);
      memory.set(entry.file, copy);
      copy.readers++;
      return { tier: 'memory', bytes: copy.bytes, async release() {
        if (--copy.readers === 0 && !copy.cached) memoryBytes -= copy.bytes.length;
      } };
    }
    entry.diskReaders++;
    const release = () => { if (--entry.diskReaders === 0 && entry.unlinked) diskBytes -= entry.size; };
    let handle: FileHandle;
    try { handle = await open(entry.file, 'r'); }
    catch {
      release();
      if (isCached(entry)) await evict(entry);
      return;
    }
    if (closed || entries.get(key) !== entry) {
      try { await handle.close(); } finally { release(); }
      return;
    }
    promote(entry);
    return { tier: 'disk', handle, async release() {
      try { await handle.close(); } finally { release(); }
    } };
  }

  async function reconcile(snapshot: ReadonlyMap<string, BigIntStats>, ignored: ReadonlySet<string>): Promise<void> {
    const moves = new Map<string, string | null>();
    for (const [key, stat] of snapshot) {
      if (ignored.has(key) || !stat.ino) continue;
      const id = identity(stat);
      moves.set(id, moves.has(id) ? null : key);
    }
    for (const entry of [...entries.values()]) {
      if (ignored.has(entry.key)) continue;
      const current = snapshot.get(entry.key);
      if (current && (version(current) === version(entry.stat) ||
          (entry.moved && identity(current) === identity(entry.stat)))) continue;
      const moved = !current && entry.stat.ino && moves.get(identity(entry.stat));
      if (moved && !entries.has(moved)) relocate(entry.key, moved);
      else {
        cancel((key) => key === entry.key);
        await evict(entry);
      }
    }
    const changed = (job: Job) => {
      if (ignored.has(job.key)) return false;
      const current = snapshot.get(job.key);
      return !current || version(current) !== version(job.stat);
    };
    if (active && changed(active)) active.cancelled = true;
    for (const [key, job] of queue) if (changed(job)) queue.delete(key);
  }

  async function close(): Promise<void> {
    closed = true;
    cancel(() => true);
    nextPromotion = undefined;
    await Promise.allSettled([filling, promoting]);
    for (const file of memory.keys()) dropMemory(file);
    entries.clear();
  }

  return {
    close,
    trackRead(key: string) {
      const token = { valid: !closed };
      const tokens = reads.get(key) ?? new Set();
      reads.set(key, tokens);
      tokens.add(token);
      return {
        isCurrent: () => token.valid,
        close() {
          tokens.delete(token);
          if (!tokens.size) reads.delete(key);
        },
      };
    },
    lookup,
    schedule,
    reconcile,
    relocate,
    invalidate: (key: string) => invalidateMatching((candidate) => key === candidate),
    invalidateFolder: (folder: string) => invalidateMatching((key) => key.startsWith(folder + path.sep)),
  };
}

export type PdfFileCache = ReturnType<typeof createPdfFileCache>;
