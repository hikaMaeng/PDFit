import { popupPosition } from '../../model/viewerPopupGeometry.js';
import { usePhoneViewer } from '../../hooks/usePhoneViewer.js';
import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { viewerPopupTitleBarProps } from './viewerPopupTitleBar.js';

type Offset = { x: number; y: number };
type Drag = { id: number; clientX: number; clientY: number; start: Offset };

const origin = { x: 0, y: 0 };
const arrowOffsets: Partial<Record<string, Offset>> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
};

/** Add a session-only offset to the position chosen by MUI Dialog or Popover. */
export function useViewerPopupOffset(open: boolean) {
  const phone = usePhoneViewer();
  const paperRef = useRef<HTMLDivElement>(null);
  const offset = useRef(origin);
  const drag = useRef<Drag | null>(null);

  useLayoutEffect(() => {
    if (open && !phone) return;
    offset.current = origin;
    drag.current = null;
    paperRef.current?.style.removeProperty('translate');
  }, [open, phone]);

  function moveTo(next: Offset) {
    const paper = paperRef.current;
    if (!paper) return;
    const { left, top, width, height } = paper.getBoundingClientRect();
    const root = document.documentElement;
    const baseX = left - offset.current.x;
    const baseY = top - offset.current.y;
    const { x, y } = popupPosition({ x: baseX + next.x, y: baseY + next.y, width, height },
      { width: root.clientWidth, height: root.clientHeight });
    offset.current = { x: x - baseX, y: y - baseY };
    // MUI owns transform (Grow) and top/left (anchor positioning).
    paper.style.translate = `${offset.current.x}px ${offset.current.y}px`;
  }

  useLayoutEffect(() => {
    if (!open || phone) return;
    const keepInView = () => {
      if (offset.current !== origin) moveTo(offset.current);
    };
    window.addEventListener('resize', keepInView);
    return () => window.removeEventListener('resize', keepInView);
  }, [open, phone]);

  const finish = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerId === drag.current?.id) drag.current = null;
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const start = drag.current;
    if (!start || event.pointerId !== start.id) return;
    moveTo({ x: start.start.x + event.clientX - start.clientX, y: start.start.y + event.clientY - start.clientY });
  };
  const titleBarProps = viewerPopupTitleBarProps({
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!event.isPrimary || event.button !== 0 || drag.current) return;
      event.stopPropagation();
      if (event.pointerType !== 'touch') {
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
      }
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, clientX: event.clientX, clientY: event.clientY, start: offset.current };
    },
    onPointerMove: move,
    onPointerUp(event: PointerEvent<HTMLElement>) {
      move(event);
      finish(event);
    },
    onPointerCancel: finish,
    onLostPointerCapture: finish,
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      const direction = arrowOffsets[event.key];
      if (!direction || drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? 20 : 5;
      moveTo({ x: offset.current.x + direction.x * step, y: offset.current.y + direction.y * step });
    },
  });

  return { paperRef, titleBarProps: phone ? {} : titleBarProps };
}
