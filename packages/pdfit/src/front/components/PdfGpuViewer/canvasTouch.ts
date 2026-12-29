import type { PdfGpuViewerController } from '@pdfgpu/core';
import type { useCanvasMove } from './useCanvasMove.js';

type Canvas = Pick<ReturnType<typeof useCanvasMove>, 'model' | 'beginTouchPan'>;
const controls = 'aside, button, input, textarea, select, [contenteditable="true"], [role="button"], [role="group"], [role="dialog"], [role="scrollbar"]';

function pair(touches: TouchList) {
  const [a, b] = touches;
  return {
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
  };
}

/** Keep native one-finger scrolling until both contacts are on this PDF. */
export function bindCanvasTouch(
  frame: HTMLElement, controller: PdfGpuViewerController, { model, beginTouchPan }: Canvas,
  setZoom: (zoom: number) => void, cancelSwipe: () => void,
) {
  const listeners = new AbortController();
  const options = { capture: true, passive: false, signal: listeners.signal };
  let tracking = false;
  let update: ((touches: TouchList) => void) | undefined;

  function begin(touches: TouchList) {
    const start = pair(touches);
    const { activePage, zoom } = controller.getState();
    const page = (activePage ?? 1) - 1;
    const origin = controller.getPageTransform(page);
    if (!origin) return;
    const pan = beginTouchPan(origin);
    if (!pan) return;
    const rect = frame.getBoundingClientRect();
    const anchorX = start.x - rect.left - model.position.x - origin.e;
    const anchorY = start.y - rect.top - model.position.y - origin.f;
    let pinching = false;
    return (next: TouchList) => {
      const current = pair(next);
      // A little finger jitter while panning must not exit fit mode.
      if (start.distance >= 8 && Math.abs(current.distance - start.distance) >= 6) pinching = true;
      if (pinching) setZoom(zoom * current.distance / start.distance);
      const transform = controller.getPageTransform(page);
      if (!transform) return;
      const scale = controller.getState().zoom / zoom;
      model.panTo(
        current.x - rect.left - transform.e - anchorX * scale,
        current.y - rect.top - transform.f - anchorY * scale,
        Math.max(0, frame.clientWidth - 32), Math.max(0, frame.clientHeight - 32), pan(transform, scale),
      );
    };
  }

  frame.addEventListener('touchstart', event => {
    const { touches } = event;
    if (touches.length < 2) return reset();
    cancelSwipe();
    if (tracking) {
      event.preventDefault();
      update = undefined;
      return;
    }
    if (touches.length !== 2 || !event.cancelable || !Array.from(touches).every(({ target }) =>
      target instanceof Element && frame.contains(target) && !target.closest(controls))) return;
    update = begin(touches);
    if (!update) return;
    tracking = true;
    event.preventDefault();
    // Move mode may have captured the first finger before the second landed.
    const pointer = frame.dataset.canvasDragging;
    if (pointer !== undefined && model.finish(Number(pointer))) delete frame.dataset.canvasDragging;
  }, options);

  frame.addEventListener('touchmove', event => {
    if (!tracking) return;
    if (event.cancelable) event.preventDefault();
    if (event.touches.length === 2) update?.(event.touches);
    else update = undefined;
  }, options);

  function end(event: TouchEvent) {
    if (!tracking) return;
    if (event.cancelable) event.preventDefault();
    update = undefined;
    tracking = event.touches.length > 0;
  }
  function reset() {
    tracking = false;
    update = undefined;
  }
  frame.addEventListener('touchend', end, options);
  frame.addEventListener('touchcancel', end, options);
  window.addEventListener('blur', reset, { signal: listeners.signal });
  return () => {
    listeners.abort();
    reset();
  };
}
