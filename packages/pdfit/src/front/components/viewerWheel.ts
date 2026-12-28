import type { ViewerWheelEvent } from './useNonPassiveWheel.js';

/** Handle zoom once, before the wheel reaches PDFGPU or a preview. */
export function zoomOnCtrlWheel(event: Pick<WheelEvent, 'ctrlKey' | 'deltaY' | 'preventDefault' | 'stopPropagation'>,
  stepZoom: (direction: -1 | 1) => void): boolean {
  if (!event.ctrlKey) return false;
  event.preventDefault();
  event.stopPropagation();
  if (event.deltaY !== 0) stepZoom(event.deltaY < 0 ? 1 : -1);
  return true;
}

/** Forwards page-mode wheel input from viewer overlays to the native viewer viewport. */
export function forwardPageModeWheel(
  event: ViewerWheelEvent,
  viewport: HTMLElement | null,
  pageMode: boolean,
): void {
  if (!pageMode || !viewport) return;
  const target = event.target;
  if (target instanceof Node && viewport.contains(target)) return;

  event.preventDefault();
  viewport.dispatchEvent(new WheelEvent('wheel', {
    bubbles: false,
    cancelable: true,
    ctrlKey: event.ctrlKey,
    deltaMode: event.deltaMode,
    deltaX: event.deltaX,
    deltaY: event.deltaY,
  }));
}
