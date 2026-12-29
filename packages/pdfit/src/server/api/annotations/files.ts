import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { isStickerId, maxPngBytes, parseStickers, type Sticker } from '../../../common/protocol/stickers/index.js';
import type { MetadataStore } from '../../../shared/index.js';

type Roots = MetadataStore['stickerRoots'];
const origin = 'https://pdfit.neurondev.net/stickers/';
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');

export async function decodePng(bytes: Buffer) {
  if (!Buffer.isBuffer(bytes) || bytes.length > maxPngBytes ||
    !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('PNG required');
  const image = sharp(bytes, { limitInputPixels: 4096 ** 2, failOn: 'warning' });
  const { format, width, height, pages } = await image.metadata();
  if (format !== 'png' || !width || !height || width > 4096 || height > 4096 || (pages ?? 1) !== 1)
    throw new Error('Unsupported PNG dimensions');
  const png = await image.png().toBuffer();
  const thumb = await sharp(png).resize(144, 144, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  return { width, height, png, thumb };
}

async function writeAtomic(root: string, name: string, data: Buffer) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory()) throw new Error('Invalid sticker directory');
  const temporary = path.join(root, randomUUID() + '.tmp');
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
    await rename(temporary, path.join(root, name));
  } finally { await rm(temporary, { force: true }); }
}

async function local(root: string, name: string): Promise<Buffer | null> {
  try {
    const file = path.join(root, name);
    if (!(await lstat(root)).isDirectory() || !(await lstat(file)).isFile()) throw new Error('Invalid sticker path');
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function resource(roots: Roots, name: string, limit: number) {
  const file = await local(roots.source, name);
  if (file) {
    if (file.length > limit) throw new Error('Oversized sticker resource');
    return file;
  }
  const res = await fetch(origin + name, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!res.ok || !res.body) throw new Error('Sticker service unavailable');
  let size = 0;
  const parts: Uint8Array[] = [];
  for await (const piece of res.body) {
    size += piece.length;
    if (size > limit) throw new Error('Oversized sticker resource');
    parts.push(piece);
  }
  return Buffer.concat(parts);
}

export function readCatalog(bytes: Buffer) {
  const data = JSON.parse(bytes.toString('utf8'));
  const items = parseStickers(data.stickers);
  if (data.version !== 1 || items.length > 2000 || new Set(items.map(item => item.id)).size !== items.length ||
    items.some(item => !item.id.startsWith('public-') || item.width > 4096 || item.height > 4096))
    throw new Error('Invalid sticker catalog');
  return items;
}

// One public catalog per installation. A failed refresh keeps the last valid copy.
let catalog: { root: string; expires: number; result: Promise<{ items: Sticker[]; offline: boolean }> } | undefined;
export function loadCatalog(roots: Roots) {
  if (catalog?.root === roots.cache && catalog.expires > Date.now()) return catalog.result;
  const result = (async () => {
    try {
      const bytes = await resource(roots, 'catalog.json', 1024 * 1024);
      const items = readCatalog(bytes);
      await writeAtomic(roots.cache, 'catalog.json', bytes);
      return { items, offline: false };
    } catch {
      const cached = await local(roots.cache, 'catalog.json');
      if (cached) {
        try { return { items: readCatalog(cached), offline: true }; } catch { /* Personal stickers still work. */ }
      }
      return { items: [], offline: true };
    }
  })();
  catalog = { root: roots.cache, expires: Date.now() + 60_000, result };
  return result;
}

export async function uploadSticker(store: MetadataStore, bytes: Buffer, tags: string[] = []) {
  const { width, height, png, thumb } = await decodePng(bytes);
  const id = 'private-' + digest(bytes);
  const root = store.stickerRoots.personal;
  await writeAtomic(root, id + '.png', png);
  await writeAtomic(root, id + '.thumb.png', thumb);
  await store.stickers.register({ id, width, height, tags });
  return id;
}

const pending = new Map<string, Promise<void>>();
export async function stickerImage(roots: Roots, id: string, small: boolean) {
  if (!isStickerId(id)) return null;
  const shared = id.startsWith('public-');
  const root = shared ? roots.cache : roots.personal;
  const name = id + (small ? '.thumb.png' : '.png');
  const file = await local(root, name);
  if (file || !shared) return file;
  const item = (await loadCatalog(roots)).items.find(entry => entry.id === id);
  if (!item) return null;
  const key = path.join(root, id);
  if (!pending.has(key)) pending.set(key, (async () => {
    const bytes = await resource(roots, id + '.png', maxPngBytes);
    if ('public-' + digest(bytes) !== id) throw new Error('Sticker content changed');
    const { width, height, png, thumb } = await decodePng(bytes);
    if (width !== item.width || height !== item.height) throw new Error('Sticker dimensions changed');
    await writeAtomic(root, id + '.png', png);
    await writeAtomic(root, id + '.thumb.png', thumb);
  })().finally(() => pending.delete(key)));
  await pending.get(key);
  return local(root, name);
}

export async function prepareSticker(store: MetadataStore, id: string) {
  if (!await stickerImage(store.stickerRoots, id, false)) return false;
  if (id.startsWith('public-')) {
    const item = (await loadCatalog(store.stickerRoots)).items.find(entry => entry.id === id);
    if (item) await store.stickers.register(item);
  }
  return true;
}
