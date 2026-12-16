import fs from 'node:fs/promises';
import path from 'node:path';
import { thumbnailIdentityHash } from '../thumbnails/thumbnailStore.js';
import type { BookCoverSource, CoverImageType, LocalCoverSource } from '../../common/protocol/covers/index.js';

/**
 * A real-book cover the user chose for one PDF, replacing its rendered first page.
 *
 * State contract:
 *   key       (folder, filename) of a local library file, hashed exactly like thumbnails
 *   scope     one library (one thumbnail root); `<thumbnailRoot>/covers`
 *   lifetime  until the user restores the first page or deletes the file
 *   bound     one image plus one JSON record per library file; replacing deletes the old image
 *   relocated by `move` on a file or folder rename or move
 *
 * Unlike rendered thumbnails it does not depend on the PDF's modification stamp: an
 * edited PDF keeps the cover the user picked.
 */
export interface CoverOverrideRecord {
  folder: string;
  filename: string;
  /** Changes on every replacement; the client puts it in the thumbnail URL as `c`. */
  version: string;
  type: CoverImageType;
  source: BookCoverSource | LocalCoverSource;
  title: string;
  imageUrl?: string;
  pageUrl?: string;
  at: string;
}

export interface CoverOverride extends CoverOverrideRecord { path: string }

export interface CoverOverrideStore {
  readonly root: string;
  get(folder: string, filename: string): Promise<CoverOverride | null>;
  list(): Promise<CoverOverrideRecord[]>;
  set(folder: string, filename: string, image: { bytes: Buffer; type: CoverImageType }, meta: Pick<CoverOverrideRecord, 'source' | 'title' | 'imageUrl' | 'pageUrl'>): Promise<CoverOverrideRecord>;
  remove(folder: string, filename: string): Promise<boolean>;
  move(from: { folder: string; filename: string }, to: { folder: string; filename: string }): Promise<boolean>;
}

const EXTENSION: Record<CoverImageType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const IMAGE_NAME = /^([0-9a-f]{40})\.([0-9a-z]{1,16})\.(jpg|png|webp)$/;
const RECORD_NAME = /^([0-9a-f]{40})\.json$/;
const COVER_LIST_BATCH_SIZE = 8;
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

function isRecord(value: unknown): value is CoverOverrideRecord {
  const record = value as Partial<CoverOverrideRecord> | null;
  return Boolean(record) && typeof record?.folder === 'string' && typeof record.filename === 'string'
    && typeof record.version === 'string' && /^[0-9a-z]{1,16}$/.test(record.version)
    && (record.type === 'image/jpeg' || record.type === 'image/png' || record.type === 'image/webp');
}

// The catalog holds the validated image version. sendFile checks the image
// itself, so a reader need not read a sidecar or stat the same asset twice.
export function catalogCover(root: string, record: CoverOverrideRecord | null): CoverOverride | null {
  if (!isRecord(record)) return null;
  const hash = thumbnailIdentityHash(record.folder, record.filename);
  return { ...record, path: path.join(root, `${hash}.${record.version}.${EXTENSION[record.type]}`) };
}

export function createCoverOverrideStore(root: string): CoverOverrideStore {
  const resolvedRoot = path.resolve(root);
  const recordPath = (hash: string) => path.join(resolvedRoot, `${hash}.json`);
  const imageName = (hash: string, version: string, type: CoverImageType) => `${hash}.${version}.${EXTENSION[type]}`;
  // Monotonic within the process even when two replacements land in the same millisecond.
  let lastVersion = 0;
  const nextVersion = () => { lastVersion = Math.max(Date.now(), lastVersion + 1); return lastVersion.toString(36); };
  const pendingWrites = new Map<string, Promise<unknown>>();

  function write<T>(hash: string, update: () => Promise<T>): Promise<T> {
    const pending = (pendingWrites.get(hash) ?? Promise.resolve()).then(update, update);
    pendingWrites.set(hash, pending);
    return pending.finally(() => {
      if (pendingWrites.get(hash) === pending) pendingWrites.delete(hash);
    });
  }

  async function readRecord(hash: string): Promise<CoverOverrideRecord | null> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(recordPath(hash), 'utf8'));
      return isRecord(parsed) ? parsed : null;
    } catch (error) {
      if (isMissing(error) || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  async function removeImages(hash: string, keep?: string) {
    let names: string[];
    try { names = await fs.readdir(resolvedRoot); } catch { return; }
    for (const name of names) {
      const match = IMAGE_NAME.exec(name);
      if (match && match[1] === hash && name !== keep) await fs.rm(path.join(resolvedRoot, name), { force: true });
    }
  }

  return {
    root: resolvedRoot,
    async get(folder, filename) {
      const hash = thumbnailIdentityHash(folder, filename);
      const record = await readRecord(hash);
      if (!record || record.folder !== folder || record.filename !== filename) return null;
      const imagePath = path.join(resolvedRoot, imageName(hash, record.version, record.type));
      try {
        if (!(await fs.stat(imagePath)).isFile()) return null;
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
      return { ...record, path: imagePath };
    },
    async list() {
      let names: string[];
      try { names = await fs.readdir(resolvedRoot); }
      catch (error) { if (isMissing(error)) return []; throw error; }
      const records: CoverOverrideRecord[] = [];
      // Overlap SMB round trips without opening the entire library at once.
      const hashes = names.flatMap((name) => RECORD_NAME.exec(name)?.[1] ?? []);
      for (let offset = 0; offset < hashes.length; offset += COVER_LIST_BATCH_SIZE) {
        const batch = await Promise.all(hashes.slice(offset, offset + COVER_LIST_BATCH_SIZE).map(readRecord));
        for (const record of batch) if (record) records.push(record);
      }
      return records;
    },
    set(folder, filename, image, meta) {
      const hash = thumbnailIdentityHash(folder, filename);
      return write(hash, async () => {
        await fs.mkdir(resolvedRoot, { recursive: true });
        const version = nextVersion();
        const name = imageName(hash, version, image.type);
        const imagePath = path.join(resolvedRoot, name);
        const imageTemporary = `${imagePath}.tmp`;
        const recordTemporary = `${recordPath(hash)}.tmp`;
        const record: CoverOverrideRecord = { folder, filename, version, type: image.type, source: meta.source, title: meta.title, ...(meta.imageUrl ? { imageUrl: meta.imageUrl } : {}), ...(meta.pageUrl ? { pageUrl: meta.pageUrl } : {}), at: new Date().toISOString() };
        try {
          await fs.writeFile(imageTemporary, image.bytes);
          await fs.rename(imageTemporary, imagePath);
          await fs.writeFile(recordTemporary, `${JSON.stringify(record)}\n`, 'utf8');
          await fs.rename(recordTemporary, recordPath(hash));
        } catch (error) {
          await Promise.allSettled([imageTemporary, recordTemporary, imagePath].map((file) => fs.rm(file, { force: true })));
          throw error;
        }
        await removeImages(hash, name);
        return record;
      });
    },
    remove(folder, filename) {
      const hash = thumbnailIdentityHash(folder, filename);
      return write(hash, async () => {
        const record = await readRecord(hash);
        await fs.rm(recordPath(hash), { force: true });
        await removeImages(hash);
        return Boolean(record);
      });
    },
    async move(from, to) {
      if (from.folder === to.folder && from.filename === to.filename) return false;
      const current = await this.get(from.folder, from.filename);
      if (!current) return false;
      const bytes = await fs.readFile(current.path);
      await this.set(to.folder, to.filename, { bytes, type: current.type }, current);
      await this.remove(from.folder, from.filename);
      return true;
    },
  };
}
