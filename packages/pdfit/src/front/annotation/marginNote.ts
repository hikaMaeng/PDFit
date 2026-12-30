import type { Annotation, MarginNote, NotePlacement } from '../../common/protocol/annotations/index.js';
import { createBrowserUuid } from '../browserUuid.js';

export type Side = NotePlacement['side'];
export const noteColors = ['#fff0a8', '#ffcbb9', '#ffd1e1', '#e2d6ff', '#c5e6ff', '#c7f0d8'];
export const edgeGap = 32;
const step = 26;
const defaultHeight = 200;
const minWidth = 168;
const minHeight = 104;

export function isMarginNote(item: Annotation): item is MarginNote {
  if (item.type !== 'text' || !item.geometry.margin) return false;
  const { margin, x, y, width, height, text } = item.geometry;
  return (margin.side === 'left' || margin.side === 'right') && typeof margin.title === 'string'
    && typeof text === 'string' && Number.isSafeInteger(margin.order) && Number.isSafeInteger(margin.slot)
    && [x, y, width, height, margin.initialY, margin.column].every(Number.isFinite) && width >= minWidth && height > 0;
}

export function nextOrder(notes: readonly MarginNote[]) {
  return notes.reduce((order, item) => Math.max(order, item.geometry.margin.order), 0) + 1;
}

export function createMarginNote(documentId: string, pageIndex: number, side: Side, pageHeight: number, notes: readonly MarginNote[]): MarginNote {
  let last: NotePlacement | undefined;
  for (const item of notes) {
    const placement = item.geometry.margin;
    if (item.pageIndex === pageIndex && placement.side === side && (!last || placement.slot > last.slot)) last = placement;
  }
  const height = Math.min(defaultHeight, pageHeight);
  const top = last ? last.initialY * pageHeight + step : 0;
  const wrap = top + height > pageHeight + 1e-6;
  const column = (last?.column ?? 0) + (wrap ? 1 : 0);
  const initialY = wrap ? 0 : top / pageHeight;
  const time = new Date().toISOString();
  return {
    id: createBrowserUuid(), documentId, pageIndex, type: 'text', createdAt: time, updatedAt: time,
    // Older viewers only understand page text. Keep their inline glyphs transparent.
    style: { color: '#302b23', opacity: 0, strokeWidth: 1, fillColor: noteColors[0] },
    geometry: {
      text: '', fontSize: 14, width: 280, height,
      x: edgeGap + column * step, y: initialY,
      margin: { side, title: '', order: nextOrder(notes), slot: (last?.slot ?? -1) + 1, column, initialY },
    },
  };
}

export function noteBox({ x, y, width, height }: MarginNote['geometry'], pageHeight: number) {
  const h = Math.min(height, pageHeight);
  return { x: Math.max(edgeGap, x), y: Math.max(0, Math.min(y * pageHeight, pageHeight - h)), width, height: h };
}

export function dragNote(geometry: MarginNote['geometry'], pageHeight: number, action: 'move' | 'resize', dx: number, dy: number) {
  const { x, y, width, height } = noteBox(geometry, pageHeight);
  const left = geometry.margin.side === 'left';
  if (action === 'move') {
    return { ...geometry, x: Math.max(edgeGap, x + (left ? -dx : dx)),
      y: Math.max(0, Math.min(pageHeight - height, y + dy)) / pageHeight };
  }
  // Once the left note reaches the paper, grow outwards instead of covering the page.
  const w = Math.max(minWidth, width + dx);
  return { ...geometry, x: left ? Math.max(edgeGap, x + width - w) : x, y: y / pageHeight,
    width: w, height: Math.min(pageHeight - y, Math.max(minHeight, height + dy)) };
}
