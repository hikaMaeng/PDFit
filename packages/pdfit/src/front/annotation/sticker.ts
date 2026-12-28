import type { AnnotationPoint, AnnotationRect, StickerAnnotation } from '../../common/protocol/annotations/index.js';
import type { Sticker } from '../../common/protocol/stickers/index.js';
import { layerPointToPagePoint, type AnnotationPageProjection } from './coordinates.js';

export function placeSticker(documentId: string, id: string, item: Sticker, viewport: AnnotationRect,
  pages: { projection: AnnotationPageProjection; rect: AnnotationRect }[]): StickerAnnotation | null {
  const midX = viewport.x + viewport.width / 2;
  const midY = viewport.y + viewport.height / 2;
  let distance = Infinity;
  let placement: StickerAnnotation | null = null;
  const now = new Date().toISOString();
  for (const { projection, rect } of pages) {
    const left = Math.max(viewport.x, rect.x), top = Math.max(viewport.y, rect.y);
    const right = Math.min(viewport.x + viewport.width, rect.x + rect.width);
    const bottom = Math.min(viewport.y + viewport.height, rect.y + rect.height);
    if (left >= right || top >= bottom) continue;
    const scale = Math.min(112 / Math.max(item.width, item.height), (right - left) * .65 / item.width,
      (bottom - top) * .65 / item.height);
    const w = item.width * scale, h = item.height * scale;
    const x = Math.max(left + w / 2, Math.min(right - w / 2, midX));
    const y = Math.max(top + h / 2, Math.min(bottom - h / 2, midY));
    const offset = Math.hypot(midX - x, midY - y);
    if (offset >= distance) continue;
    distance = offset;
    const center = layerPointToPagePoint(projection, { x: x - viewport.x, y: y - viewport.y });
    const width = w / projection.scaleX, height = h / projection.scaleY;
    placement = { id, documentId, pageIndex: projection.pageIndex, type: 'sticker',
      geometry: { stickerId: item.id, angle: 0, width, height, x: center.x - width / 2, y: center.y - height / 2 },
      style: { color: '#000000', opacity: 1, strokeWidth: 1, fillColor: null }, createdAt: now, updatedAt: now };
  }
  return placement;
}

export function transformSticker(item: StickerAnnotation, handle: string, start: AnnotationPoint, end: AnnotationPoint): StickerAnnotation {
  const g = item.geometry;
  const cx = g.x + g.width / 2, cy = g.y + g.height / 2;
  const geometry = { ...g };
  if (handle === 'rotate') {
    const angle = (p: AnnotationPoint) => Math.atan2(p.y - cy, p.x - cx);
    geometry.angle = (g.angle + (angle(end) - angle(start)) * 180 / Math.PI) % 360;
  } else if (handle === 'move') {
    geometry.x += end.x - start.x;
    geometry.y += end.y - start.y;
  } else {
    // Project the drag onto the rotated diagonal. Keep the opposite corner fixed.
    const radians = g.angle * Math.PI / 180;
    const w = handle.includes('w') ? -g.width : g.width;
    const h = handle.includes('n') ? -g.height : g.height;
    const dx = w * Math.cos(radians) - h * Math.sin(radians);
    const dy = w * Math.sin(radians) + h * Math.cos(radians);
    const factor = Math.max(4 / Math.max(g.width, g.height),
      1 + ((end.x - start.x) * dx + (end.y - start.y) * dy) / (dx * dx + dy * dy));
    geometry.width *= factor;
    geometry.height *= factor;
    geometry.x = cx + dx * (factor - 1) / 2 - geometry.width / 2;
    geometry.y = cy + dy * (factor - 1) / 2 - geometry.height / 2;
  }
  return { ...item, geometry, updatedAt: new Date().toISOString() };
}

export function stickerRotation(angle: number, rect: AnnotationRect) {
  return `rotate(${angle} ${rect.x + rect.width / 2} ${rect.y + rect.height / 2})`;
}
