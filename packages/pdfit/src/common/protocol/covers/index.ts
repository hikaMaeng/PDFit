export const MAX_COVER_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_LOCAL_COVER_PIXELS = 24_000_000;
export const THUMBNAIL_WIDTH = 180;
export const THUMBNAIL_HEIGHT = 240;
export const THUMBNAIL_SIZE = `${THUMBNAIL_WIDTH}x${THUMBNAIL_HEIGHT}`;
export const COVER_PREVIEW_KEY = THUMBNAIL_SIZE + '-jpg1';

export function thumbnailScale(page: { width: number; height: number }, width = THUMBNAIL_WIDTH): number {
  return Math.min(width / page.width, THUMBNAIL_HEIGHT / page.height);
}
export const COVER_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export type CoverImageType = (typeof COVER_IMAGE_TYPES)[number];
export type BookCoverSource = 'YES24' | 'Open Library';
export type LocalCoverSource = 'clipboard' | 'upload';

export function isLocalCoverSource(value: unknown): value is LocalCoverSource {
  return value === 'clipboard' || value === 'upload';
}

export function sniffCoverImageType(bytes: Uint8Array): CoverImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}
