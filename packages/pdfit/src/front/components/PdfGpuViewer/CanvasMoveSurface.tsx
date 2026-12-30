import { Box } from '@mui/material';
import { useSyncExternalStore, type PointerEvent, type ReactNode } from 'react';
import type { CanvasMoveModel, CanvasPan, CanvasPosition } from '../../model/canvasPosition.js';

// See docs/internals.md#canvas-movement.
export function PositionedCanvas({ position, rightInset, children }: { position: CanvasPosition; rightInset: number; children: ReactNode }) {
  useSyncExternalStore(position.subscribe, position.getVersion, position.getVersion);
  const { x, y } = position;
  return <Box sx={{ position: 'absolute', inset: 0, right: `${rightInset}px` }} style={{ transform: x || y ? `translate(${x}px, ${y}px)` : undefined }}>
    {children}
  </Box>;
}

export function CanvasMoveSurface() {
  return <Box aria-hidden="true" sx={{
    position: 'absolute', inset: 0, zIndex: 5, cursor: 'grab', touchAction: 'none', userSelect: 'none',
  }} />;
}

// Capture on the stationary frame before a text, annotation or clip drag can start.
export function canvasDragHandlers(model: CanvasMoveModel, disabled: boolean, beginPan?: () => CanvasPan | undefined) {
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.dataset.canvasDragging !== String(event.pointerId)) return;
    model.finish(event.pointerId);
    delete event.currentTarget.dataset.canvasDragging;
  };

  return {
    onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
      if (disabled || !event.isPrimary || event.button !== 0) return;
      const temporary = event.shiftKey && event.pointerType === 'mouse';
      if (!temporary && !model.isEnabled()) return;
      const target = event.target;
      if (!(target instanceof Element) || !event.currentTarget.contains(target) ||
          target.closest('button, input, textarea, select, [data-margin-note], [contenteditable="true"], [role="dialog"], [role="scrollbar"]')) return;
      if (!model.start(event.pointerId, event.clientX, event.clientY, temporary, beginPan?.())) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.dataset.canvasDragging = String(event.pointerId);
    },
    onPointerMoveCapture(event: PointerEvent<HTMLDivElement>) {
      const target = event.currentTarget;
      if (!target.hasPointerCapture(event.pointerId)) return;
      model.dragTo(event.pointerId, event.clientX, event.clientY, Math.max(0, target.clientWidth - 32), Math.max(0, target.clientHeight - 32));
    },
    onPointerUpCapture: finish,
    onPointerCancelCapture: finish,
    onLostPointerCapture: finish,
  };
}
