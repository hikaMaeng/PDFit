import type { BookmarkRect } from '../../../common/protocol/bookmarks/index.js';

export type ClipHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se';
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/** All coordinates are CSS pixels relative to the page, including partially visible pages. */
export function adjustClip(start: BookmarkRect, handle: ClipHandle, dx: number, dy: number,
  page: { width: number; height: number }): BookmarkRect {
  if (handle === 'move') return {
    ...start, x: clamp(start.x + dx, 0, page.width - start.width), y: clamp(start.y + dy, 0, page.height - start.height),
  };
  const right = start.x + start.width;
  const bottom = start.y + start.height;
  const x = handle.endsWith('w') ? clamp(start.x + dx, 0, right - 8) : start.x;
  const y = handle.startsWith('n') ? clamp(start.y + dy, 0, bottom - 8) : start.y;
  return {
    x, y,
    width: (handle.endsWith('e') ? clamp(right + dx, Math.min(x + 8, page.width), page.width) : right) - x,
    height: (handle.startsWith('s') ? clamp(bottom + dy, Math.min(y + 8, page.height), page.height) : bottom) - y,
  };
}
