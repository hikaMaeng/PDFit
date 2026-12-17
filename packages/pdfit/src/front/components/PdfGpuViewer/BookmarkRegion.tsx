import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Box } from '@mui/material';
import type { BookmarkRecord, BookmarkRect, BookmarkCaptureUpdate } from '../../../common/protocol/bookmarks/index.js';
import { BookmarkActions, type ClipTools } from './BookmarkActions.js';
import { adjustClip, type ClipHandle } from './clipGeometry.js';

type Gesture = {
  id: number; handle: ClipHandle; x: number; y: number;
  start: BookmarkRect; page: DOMRect; item: BookmarkRecord;
};
type Props = {
  item: BookmarkRecord;
  tools: ClipTools;
  interactive: boolean;
  pageElement: () => Element | null;
  capture: (rect: BookmarkRect, page: DOMRect) => Promise<Omit<BookmarkCaptureUpdate, 'previousRect'>>;
  recent?: boolean;
};

export function BookmarkRegion({ item, tools, interactive, pageElement, capture, recent }: Props) {
  const drag = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<BookmarkRect | null>(null);
  const editable = interactive && !!tools.recapture && !tools.busy && !item.id.startsWith('pending-bookmark-');
  useLayoutEffect(() => {
    if (interactive) return;
    drag.current = null;
    setPreview(null);
  }, [interactive]);

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!editable || !event.isPrimary || event.button !== 0 || drag.current) return;
    const page = pageElement()?.getBoundingClientRect();
    if (!page?.width || !page.height) return;
    event.stopPropagation();
    event.preventDefault();
    const hit = event.target as HTMLElement;
    const handle = (hit.dataset.clipHandle ?? 'move') as ClipHandle;
    const box = event.currentTarget.getBoundingClientRect();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, handle, x: event.clientX, y: event.clientY, page, item,
      start: { x: box.left - page.left, y: box.top - page.top, width: box.width, height: box.height } };
  }
  function cancel(event: PointerEvent) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setPreview(null);
  }
  function change(event: PointerEvent, finish: boolean) {
    const gesture = drag.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    event.stopPropagation();
    const { start, handle, page } = gesture;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!editable || gesture.item.imageUrl !== item.imageUrl || Math.max(Math.abs(dx), Math.abs(dy)) < 3) {
      if (finish || !editable || gesture.item.imageUrl !== item.imageUrl) cancel(event);
      else setPreview(null);
      return;
    }
    const next = adjustClip(start, handle, dx, dy, page);
    setPreview({ ...next, x: next.x - start.x, y: next.y - start.y });
    if (!finish) return;
    drag.current = null;
    const current = pageElement()?.getBoundingClientRect();
    if (!current || current.width !== page.width || current.height !== page.height ||
      (next.x === start.x && next.y === start.y && next.width === start.width && next.height === start.height)) {
      setPreview(null);
      return;
    }
    void tools.recapture?.(item, () => capture(next, current)).finally(() => setPreview(null));
  }

  return <Box sx={{
    position: 'absolute', inset: 0, pointerEvents: 'none',
    ...(preview && { left: preview.x, top: preview.y, width: preview.width, height: preview.height }),
    '&:hover .clip-actions, &:focus-within .clip-actions': { opacity: 1 },
    '&:hover .clip-corner, &:focus-within .clip-corner': { opacity: 1 },
  }}>
    <Box component="div" data-testid="clip-region" data-clip-comment={interactive ? undefined : item.comment || undefined} onPointerDown={begin}
      onPointerMove={(event: PointerEvent) => change(event, false)} onPointerUp={(event: PointerEvent) => change(event, true)}
      onPointerCancel={cancel} onLostPointerCapture={cancel}
      onTouchStart={(event) => { if (editable) event.stopPropagation(); }}
      sx={{ position: 'absolute', inset: 0, border: `2px ${preview ? 'dashed' : 'solid'} ${item.borderColor}`,
        boxSizing: 'border-box', pointerEvents: interactive ? 'auto' : 'none',
        cursor: editable ? 'move' : 'inherit', touchAction: editable ? 'none' : 'auto' }}>
      {item.fillColor && <Box sx={{ position: 'absolute', inset: 0, bgcolor: item.fillColor, opacity: item.fillOpacity, pointerEvents: 'none' }} />}
      {editable && (['nw', 'ne', 'sw', 'se'] as const).map((handle) => <Box key={handle}
        className="clip-corner" data-clip-handle={handle} data-testid={'clip-resize-' + handle}
        sx={{ position: 'absolute', width: 18, height: 18, cursor: handle + '-resize', touchAction: 'none',
          left: handle.endsWith('w') ? -10 : 'auto', right: handle.endsWith('e') ? -10 : 'auto',
          top: handle.startsWith('n') ? -10 : 'auto', bottom: handle.startsWith('s') ? -10 : 'auto',
          opacity: preview ? 1 : 0, '@media (hover: none)': { opacity: 0.7 },
          '&::after': { content: '""', position: 'absolute', inset: 4, bgcolor: '#fff', border: '1px solid #2563eb', pointerEvents: 'none' },
        }} />)}
    </Box>
    {interactive && (tools.canDelete || tools.recapture) && !preview && <Box className="clip-actions" sx={{
      position: 'absolute', right: 'var(--clip-actions-right, 0px)', top: 'var(--clip-actions-top, 100%)',
      mt: '7px', pointerEvents: 'auto', opacity: recent ? 1 : 0.36, transition: 'opacity .15s',
    }}>
      <Box sx={{ bgcolor: 'background.paper', borderRadius: 1, boxShadow: 4, p: '2px', border: '1px solid', borderColor: 'divider' }}>
        <BookmarkActions item={item} tools={tools} overlay />
      </Box>
    </Box>}
  </Box>;
}
