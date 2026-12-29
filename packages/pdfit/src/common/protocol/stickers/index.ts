import type { StickerAnnotation } from '../annotations/index.js';

export const isStickerId = (id: unknown): id is string => typeof id === 'string' && /^(public-|private-)[a-f0-9]{64}$/.test(id);
export type StickerList = { stickers: Sticker[]; offline: boolean };
export const stickerPath = '/stickers';
export const stickerApi = '/api/annotations' + stickerPath;
export const stickerTagsHeader = 'X-PDFit-Sticker-Tags';
export const maxPngBytes = 5 * 1024 * 1024;
export type Sticker = { id: string; width: number; height: number; tags: string[] | null };
export type StickerPages = Sticker & { pages: number[]; count: number };
export type StickerCountRequest = { documents: string[] };
export type StickerCount = { documentId: string; count: number };
export type StickerTags = { tags: string[] };

export function validStickerGeometry(value: unknown): value is StickerAnnotation['geometry'] {
  if (!value || typeof value !== 'object') return false;
  const { stickerId, angle, x, y, width, height } = value as StickerAnnotation['geometry'];
  return Object.keys(value).length === 6 && isStickerId(stickerId)
    && [angle, x, y, width, height].every(n => Number.isFinite(n) && Math.abs(n) <= 1e7)
    && width > 0 && height > 0;
}

export function parseTags(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 20 || !value.every(tag =>
    typeof tag === 'string' && tag.trim() && tag.length <= 40 && !/[,\u0000-\u001f]/.test(tag))) return null;
  return [...new Set(value.map(tag => tag.trim().normalize()))];
}

export function parseStickers(value: unknown): Sticker[] {
  if (!Array.isArray(value) || !value.every(item => item && isStickerId(item.id)
    && Number.isInteger(item.width) && item.width > 0 && Number.isInteger(item.height) && item.height > 0
    && (item.tags === null || parseTags(item.tags)))) throw new Error('Invalid sticker list');
  return value;
}

export function parseStickerPages(value: unknown): StickerPages[] {
  parseStickers(value);
  if (!Array.isArray(value) || !value.every(item => Array.isArray(item.pages)
    && item.pages.every((page: number) => Number.isInteger(page) && page > 0)
    && Number.isInteger(item.count) && item.count >= item.pages.length)) throw new Error('Invalid sticker pages');
  return value;
}

export function parseCounts(value: unknown): StickerCount[] {
  if (!Array.isArray(value) || !value.every(row => row && typeof row.documentId === 'string'
    && Number.isInteger(row.count) && row.count >= 0)) throw new Error('Invalid sticker counts');
  return value;
}

export function parseStickerList(value: unknown): StickerList {
  if (!value || typeof value !== 'object' || !('stickers' in value) || !('offline' in value)
    || typeof value.offline !== 'boolean') throw new Error('Invalid sticker catalog');
  return { stickers: parseStickers(value.stickers), offline: value.offline };
}
