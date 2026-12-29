import path from 'node:path';
import { lstat, readdir, readFile, rename, rmdir, unlink } from 'node:fs/promises';
import { active, chunkIdentity, checkDirectory, metadata, validBook, type ChunkMeta, type DiskManifest } from '../pdf-chunks/storage.js';
import type { PageEditBook } from '../pdf-page-edit/journal.js';

export interface CacheLocation { cacheRoot: string; rootFolderName: string }
export interface CacheResult { files: number; bytes: number; skipped: number; moved: number }
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
const key = /^[a-f0-9]{32}$/;

function location({cacheRoot, rootFolderName}: CacheLocation, book: PageEditBook) {
  if (!validBook(book)) throw new Error('Invalid cache path');
  return path.join(cacheRoot, book.folder === rootFolderName ? '' : book.folder, book.filename);
}

async function owned(root: string) {
  const marker = path.join(root, '.pdfit-chunks');
  await checkDirectory(root, marker);
  if (!(await lstat(marker)).isFile() || await readFile(marker, 'utf8') !== 'v1') throw new Error('Unknown chunk cache');
}

export async function cacheExists(cache: CacheLocation) {
  try { await checkDirectory(cache.cacheRoot,cache.cacheRoot); }
  catch (error) { if (missing(error)) return false; throw error; }
  await owned(cache.cacheRoot);
  return true;
}

export async function* cachedBooks(cache: CacheLocation) {
  if (!await cacheExists(cache)) return;
  async function* scan(dir: string, parts: string[]): AsyncGenerator<PageEditBook> {
    await checkDirectory(cache.cacheRoot, dir);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const book = { folder: parts.join('/') || cache.rootFolderName, filename: entry.name };
      const target = path.join(dir, entry.name);
      // Visit children first. The caller may remove an empty book directory.
      if (parts.length < 2) yield* scan(target, [...parts, entry.name]);
      if (validBook(book) && location(cache, book) === target) yield book;
    }
  }
  yield* scan(cache.cacheRoot, []);
}

// Never remove a directory recursively. A folder may have the same name as a
// PDF, and an interrupted split may have left a file whose owner cannot be proven.
export async function collectChunks(cache: CacheLocation, book: PageEditBook, apply: boolean,
  destination?: { book: PageEditBook; keys: string[] }): Promise<CacheResult> {
  const result = { files: 0, bytes: 0, skipped: 0, moved: 0 };
  const root = cache.cacheRoot;
  const dir = location(cache, book);
  try { await checkDirectory(root, dir); }
  catch (error) { if (missing(error)) return result; throw error; }
  await owned(root);
  const entries = await readdir(dir, { withFileTypes: true });
  const names = new Set(entries.filter(e => e.isFile()).map(e => e.name));
  const files = new Map<string, { bytes: number; identity: string }>();
  const remember = async (name: string, identity?: string) => {
    const file = path.join(dir, name);
    const stat = await lstat(file, { bigint: true });
    if (!stat.isFile() || active.has(file) || (identity && chunkIdentity(stat) !== identity)) return false;
    files.set(name, { bytes: Number(stat.size), identity: chunkIdentity(stat) });
    return true;
  };
  for (const name of names) {
    if (!/^[a-f0-9]{32}\.pdf\.json$/.test(name)) continue;
    const meta = await metadata<ChunkMeta>(path.join(dir, name));
    if (!meta || meta.fileKey !== name.slice(0,32) || !meta.identity || !/^[a-f0-9]{64}$/.test(meta.hash)) continue;
    const pdf = name.slice(0,-5);
    if (names.has(pdf) && !await remember(pdf, meta.identity)) continue;
    if (!await remember(name)) files.delete(pdf);
  }
  const manifest = 'manifest.json';
  if (names.has(manifest)) {
    const disk = await metadata<DiskManifest>(path.join(dir, manifest));
    if (disk?.manifest?.generation && Array.isArray(disk.files) && disk.files.every(f => key.test(f?.fileKey))) {
      await remember(manifest);
    }
  }
  result.skipped = entries.length - files.size;
  if (apply && destination && !result.skipped && files.size && destination.keys.length &&
      destination.keys.every(k => key.test(k) && files.has(k + '.pdf')) &&
      files.size === destination.keys.length * 2 + Number(files.has(manifest))) {
    const target = location(cache, destination.book);
    await checkDirectory(root, path.dirname(target), true);
    const occupied = await lstat(target).catch(e => { if (!missing(e)) throw e; return null; });
    if (!occupied) {
      await rename(dir, target);
      result.moved = files.size;
      return result;
    }
  }
  // Unlink bytes first. The checksummed descriptor still identifies the pair after
  // a crash. Keep unknown, replaced or currently streamed files untouched.
  for (const [name, expected] of files) {
    const target = path.join(dir, name);
    if (apply) {
      await checkDirectory(root, target);
      if (active.has(target) || chunkIdentity(await lstat(target, { bigint: true })) !== expected.identity) {
        result.skipped++;
        break;
      }
      await unlink(target);
    }
    result.files++;
    result.bytes += expected.bytes;
  }
  if (apply && files.size && !result.skipped) await rmdir(dir).catch(error => {
    if (!missing(error) && error.code !== 'ENOTEMPTY') throw error;
  });
  return result;
}
