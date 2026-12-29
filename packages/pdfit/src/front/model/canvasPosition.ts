type Point = { x: number; y: number };
export type CanvasPan = (x: number, y: number) => Point;

// The row may already fit with a margin. Keep that margin when there is
// nothing hidden on the side the reader is pulling into view.
export function dragScroll(origin: number, start: number, end: number, size: number, distance: number) {
  return Math.max(Math.min(start, origin), Math.min(Math.max(end - size, origin), origin - distance));
}

export class CanvasPosition {
  x = 0;
  y = 0;
  private version = 0;
  private readonly listeners = new Set<() => void>();

  getVersion = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  moveTo(x: number, y: number) {
    if (x === this.x && y === this.y) return;
    this.x = x;
    this.y = y;
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }
}

export class CanvasMoveModel {
  readonly position = new CanvasPosition();
  private enabled = false;
  private drag: { pointerId: number; start: Point; offset: Point; pan?: CanvasPan } | null = null;
  private readonly listeners = new Set<() => void>();

  isEnabled = () => this.enabled;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  setEnabled(enabled: boolean) {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.drag = null;
    this.listeners.forEach((listener) => listener());
  }

  start(pointerId: number, x: number, y: number, temporary = false, pan?: CanvasPan) {
    if ((!this.enabled && !temporary) || this.drag) return false;
    this.drag = { pointerId, start: { x, y }, offset: { x: this.position.x, y: this.position.y }, pan };
    return true;
  }

  dragTo(pointerId: number, x: number, y: number, maxX: number, maxY: number) {
    const drag = this.drag;
    if (drag?.pointerId !== pointerId) return;
    // Use the same origin throughout the drag so reversing consumes the margin first.
    const dx = drag.offset.x + x - drag.start.x;
    const dy = drag.offset.y + y - drag.start.y;
    this.panTo(dx, dy, maxX, maxY, drag.pan);
  }

  panTo(dx: number, dy: number, maxX: number, maxY: number, pan?: CanvasPan) {
    const consumed = pan?.(dx, dy);
    this.position.moveTo(
      Math.max(-maxX, Math.min(maxX, dx - (consumed?.x ?? 0))),
      Math.max(-maxY, Math.min(maxY, dy - (consumed?.y ?? 0))),
    );
  }

  finish(pointerId: number) {
    if (this.drag?.pointerId !== pointerId) return false;
    this.drag = null;
    return true;
  }
}
