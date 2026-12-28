import type { ViewerWheelEvent } from './useNonPassiveWheel.js';

const CONTINUOUS_WHEEL_MS = 100;
const MIN_STEP = 2;
const MAX_STEP = 15;

type ZoomWheelEvent = Pick<WheelEvent, 'ctrlKey' | 'deltaY' | 'timeStamp' | 'preventDefault' | 'stopPropagation'>;

/** Keep one acceleration history per open document. Steps are signed percentage points. */
export function createCtrlWheelZoom() {
  let lastTime = -Infinity;
  let acceleratingDirection = 0;
  let step = MIN_STEP;

  return (event: ZoomWheelEvent, changeZoom: (points: number) => void): boolean => {
    if (!event.ctrlKey) {
      lastTime = -Infinity;
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.deltaY === 0) return true;

    const direction = event.deltaY < 0 ? 1 : -1;
    const elapsed = event.timeStamp - lastTime;
    lastTime = event.timeStamp;
    if (elapsed < 0 || elapsed > CONTINUOUS_WHEEL_MS) {
      step = MIN_STEP;
    } else if (direction === acceleratingDirection) {
      step = Math.min(MAX_STEP, step + 1);
    } else {
      step = Math.max(MIN_STEP, step - 1);
    }
    // A reversal brakes on every tick until the new direction can accelerate.
    if (step === MIN_STEP) acceleratingDirection = direction;
    changeZoom(direction * step);
    return true;
  };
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
