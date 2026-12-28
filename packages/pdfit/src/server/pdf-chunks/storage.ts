import { createHash, randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, statfs, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { PDF_CHUNK_SIZE, type PdfChunkManifest } from '../../common/protocol/pdfChunks.js';
import { isLibraryFolderPath } from '../../common/protocol/library-folder/index.js';
import type { PageEditBook } from '../pdf-page-edit/journal.js';
import type { StoredChunk } from '../postgres/pdfChunks.js';
import { localPdfRevision } from '../pdf-page-edit/localFile.js';
import { createLibraryPathCheck } from '../services/filesystem.js';

export interface ChunkSource extends PageEditBook {
  cacheRoot: string;
  booksRoot: string;
  rootFolderName: string;
  sourcePath: string;
  identity: string;
  physicalRevision: string;
  generation: string;
  stamp: string;
  revision: string;
  pending: boolean;
  logicalRevision: string;
  sizeBytes: number;
}

type Pages = PdfChunkManifest['pages'];
interface ChunkMeta {
  fileKey: string;
  identity: string;
  hash: string;
  sourceRevision: string;
  sourceIdentity: string;
  pages: Pages;
}

export interface ChunkJob { source: ChunkSource; missing?: StoredChunk[]; pageCount?: number }
export const checksum = (data: string) => createHash('sha256').update(data).digest('hex');
export const chunkIdentity = (stat: BigIntStats) => localPdfRevision(stat) + ':' + stat.ctimeNs;

export function validBook({ folder, filename }: PageEditBook) {
  return isLibraryFolderPath(folder) && typeof filename === 'string' && /\.pdf$/i.test(filename) &&
    !/[\\/\u0000-\u001f]/.test(filename) && (process.platform !== 'win32' || !/[:*?"<>|]/.test(filename));
}

export function directory(source: ChunkSource) {
  if (!validBook(source)) throw new Error('Invalid book');
  const folder = source.folder === source.rootFolderName ? '' : source.folder;
  return path.join(source.cacheRoot, folder, source.filename);
}

export function chunkPath(source: ChunkSource, fileKey: string) {
  if (!/^[a-f0-9]{32}$/.test(fileKey)) throw new Error('Invalid chunk key');
  return path.join(directory(source), fileKey + '.pdf');
}

export async function checkDirectory(root: string, target: string, create = false) {
  const check = createLibraryPathCheck(root);
  await check(target, create);
  if (create) {
    await mkdir(target, { recursive: true, mode: 0o700 });
    await check(target);
  }
}

// Never treat an existing user folder named __chunk as our own cache.
export async function ensureCache(root: string) {
  const marker = path.join(root, '.pdfit-chunks');
  const check = createLibraryPathCheck(root);
  await check(root, true);
  try {
    await mkdir(root, { mode: 0o700 });
    await writeFile(marker, 'v1', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  await check(marker);
  if (await readFile(marker, 'utf8') !== 'v1') throw new Error('Reserved chunk folder occupied');
}

export async function reserveDisk(root: string) {
  const { bavail, bsize } = await statfs(root);
  if (bavail * bsize < 1024 ** 3) throw new Error('Chunk cache low on space');
}

async function publishJson(file: string, value: unknown) {
  const temp = file + '.' + randomUUID() + '.part';
  try {
    const data = JSON.stringify(value);
    await writeFile(temp, JSON.stringify({ value, hash: checksum(data) }), { flag: 'wx', mode: 0o600 });
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

async function metadata<T>(file: string): Promise<T | undefined> {
  try {
    if (!(await lstat(file)).isFile()) return;
    const { value, hash } = JSON.parse(await readFile(file, 'utf8'));
    if (value && checksum(JSON.stringify(value)) === hash) return value;
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError) &&
        (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function publishChunk(source: ChunkSource, fileKey: string, tempPath: string, pages: Pages, hash: string) {
  const file = chunkPath(source, fileKey);
  await checkDirectory(source.cacheRoot, tempPath);
  if (path.dirname(tempPath) !== directory(source) || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid staged chunk');
  await rename(tempPath, file);
  const identity = chunkIdentity(await lstat(file, { bigint: true }));
  await publishJson(file + '.json', { fileKey, hash, identity, pages,
    sourceRevision: source.physicalRevision, sourceIdentity: source.identity } satisfies ChunkMeta);
}

// A page insertion can shift every following chunk. Its local page indexes,
// geometry and file identity survive as long as its database key survives.
export async function chunkMeta(source: ChunkSource, chunk: StoredChunk) {
  const file = chunkPath(source, chunk.fileKey);
  const value = await metadata<ChunkMeta>(file + '.json');
  if (!value || value.fileKey !== chunk.fileKey || value.pages?.length !== chunk.end - chunk.start + 1 ||
      !/^[a-f0-9]{64}$/.test(value.hash) ||
      (value.sourceRevision === source.physicalRevision && value.sourceIdentity !== source.identity)) return;
  try {
    const stat = await lstat(file, { bigint: true });
    if (stat.isFile() && stat.size > 0n && chunkIdentity(stat) === value.identity) return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

const manifestFile = (source: ChunkSource) => path.join(directory(source), 'manifest.json');
type DiskManifest = {
  manifest: PdfChunkManifest;
  physicalRevision: string;
  identity: string;
  files: { fileKey: string; identity: string }[];
};

export function markUnsupported(source: ChunkSource) {
  return publishJson(path.join(directory(source), 'unsupported.json'), source.identity);
}

export async function unsupported(source: ChunkSource) {
  await createLibraryPathCheck(source.cacheRoot)(directory(source), true);
  return await metadata<string>(path.join(directory(source), 'unsupported.json')) === source.identity;
}

export async function composeManifest(source: ChunkSource, plan: StoredChunk[]): Promise<DiskManifest> {
  await checkDirectory(source.cacheRoot, directory(source));
  const pages: Pages = [];
  const files: DiskManifest['files'] = [];
  for (const chunk of plan) {
    const meta = await chunkMeta(source, chunk);
    if (!meta || chunk.start !== pages.length + 1) throw new Error('Incomplete chunk set');
    for (const page of meta.pages) pages.push({ ...page, index: pages.length });
    files.push({ fileKey: chunk.fileKey, identity: meta.identity });
  }
  const manifest: PdfChunkManifest = {
    revision: source.revision, generation: source.generation, pageCount: pages.length,
    chunkSize: PDF_CHUNK_SIZE, chunks: plan.map(({ id, start, end }) => ({ id, start, end })), pages,
  };
  return { manifest, files, physicalRevision: source.physicalRevision, identity: source.identity };
}

// Retain only descriptors in use. Refcounts go away on close, including aborted HTTP streams.
const active = new Map<string, number>();

export async function publishManifest(source: ChunkSource, disk: DiskManifest, verify: () => Promise<void>) {
  const previous = await metadata<DiskManifest>(manifestFile(source));
  await verify();
  await publishJson(manifestFile(source), disk);
  if (!previous || !Array.isArray(previous.files) || previous.manifest?.generation === source.generation) return;
  const keep = new Set(disk.files.map(file => file.fileKey));
  await verify();
  for (const file of previous.files) {
    if (!file || !/^[a-f0-9]{32}$/.test(file.fileKey) || keep.has(file.fileKey)) continue;
    const target = chunkPath(source, file.fileKey);
    if (active.has(target)) continue;
    try {
      const meta = await metadata<ChunkMeta>(target + '.json');
      if (!meta || meta.fileKey !== file.fileKey || meta.identity !== file.identity) continue;
      const stat = await lstat(target, { bigint: true });
      if (!stat.isFile() || chunkIdentity(stat) !== meta.identity || active.has(target)) continue;
      await unlink(target);
      await unlink(target + '.json');
    } catch { /* Leave unknown or busy files alone. The new manifest is already complete. */ }
  }
}

export async function readManifest(source: ChunkSource, plan: StoredChunk[], pageCount: number, checkFiles: boolean) {
  try {
    await checkDirectory(source.cacheRoot, directory(source));
    const disk = await metadata<DiskManifest>(manifestFile(source));
    if (!disk) return;
    const { manifest, files } = disk;
    if (manifest.generation !== source.generation ||
        (disk.physicalRevision === source.physicalRevision && disk.identity !== source.identity) ||
        manifest.chunkSize !== PDF_CHUNK_SIZE || manifest.pages.length !== pageCount ||
        manifest.pageCount !== pageCount || !pageCount || files.length !== plan.length ||
        manifest.chunks.length !== plan.length || plan.some(({ fileKey, id, start, end }, index) => {
          const range = manifest.chunks[index];
          return files[index].fileKey !== fileKey || id !== range.id || start !== range.start || end !== range.end;
        })) return;
    if (checkFiles) {
      // Bound metadata I/O even for very long books. Individual downloads re-check the open descriptor.
      for (let i = 0; i < files.length; i += 12) {
        const valid = await Promise.all(files.slice(i, i + 12).map(async ({ fileKey, identity }) => {
          const stat = await lstat(chunkPath(source, fileKey), { bigint: true });
          return stat.isFile() && chunkIdentity(stat) === identity;
        }));
        if (!valid.every(Boolean)) return;
      }
    }
    return manifest;
  } catch (error) {
    if (!(error instanceof TypeError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function openChunk(source: ChunkSource, chunk: StoredChunk) {
  const file = chunkPath(source, chunk.fileKey);
  let handle: FileHandle | undefined;
  try {
    const meta = await chunkMeta(source, chunk);
    if (!meta) return;
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = await handle.stat({ bigint: true });
    if (stat.isFile() && stat.size > 0n && meta.identity === chunkIdentity(stat)) {
      const result = { handle, hash: meta.hash, size: Number(stat.size) };
      // This version of @types/node omits FileHandle's EventEmitter methods.
      if ('once' in handle && typeof handle.once === 'function') {
        active.set(file, (active.get(file) ?? 0) + 1);
        handle.once('close', () => {
          const n = (active.get(file) ?? 1) - 1;
          if (n) active.set(file, n);
          else active.delete(file);
        });
      }
      handle = undefined;
      return result;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  } finally {
    await handle?.close();
  }
}
