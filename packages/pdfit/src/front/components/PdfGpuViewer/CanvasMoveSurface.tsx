import { Box } from '@mui/material';
import { useSyncExternalStore, type PointerEvent, type ReactNode } from 'react';
import type { CanvasMoveModel, CanvasPosition } from '../../model/canvasPosition.js';

// See docs/internals.md#canvas-movement.
export function PositionedCanvas({ position, rightInset, children }: { position: CanvasPosition; rightInset: number; children: ReactNode }) {
  useSyncExternalStore(position.subscribe, position.getVersion, position.getVersion);
  const { x, y } = position;
  return <Box sx={{ position: 'absolute', inset: 0, right: `${rightInset}px` }} style={{ transform: x || y ? `translate(${x}px, ${y}px)` : undefined }}>
    {children}
  </Box>;
}

export function CanvasMoveSurface({ model }: { model: CanvasMoveModel }) {
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (model.finish(event.pointerId)) delete event.currentTarget.dataset.dragging;
  };

  return <Box aria-hidden="true" sx={{
    position: 'absolute', inset: 0, zIndex: 5, cursor: 'grab', touchAction: 'none', userSelect: 'none',
    '&[data-dragging]': { cursor: 'grabbing' },
  }}
    onPointerDown={(event) => {
      if (!event.isPrimary || event.button !== 0 || !model.start(event.pointerId, event.clientX, event.clientY)) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.dataset.dragging = '';
    }}
    onPointerMove={(event) => {
      const target = event.currentTarget;
      if (!target.hasPointerCapture(event.pointerId)) return;
      model.dragTo(event.pointerId, event.clientX, event.clientY, Math.max(0, target.clientWidth - 32), Math.max(0, target.clientHeight - 32));
    }}
    onPointerUp={finish}
    onPointerCancel={finish}
    onLostPointerCapture={finish}
  />;
}
