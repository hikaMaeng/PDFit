import { accountScopedName } from './browserAccount.js';
export type ViewerPopupKind = 'bot' | 'clips' | 'stickers' | 'comments' | 'ocr' | 'outline' | 'index' | 'translation' | 'study-comic' | 'study-comic-queue' | 'robo-card';
export type PopupBounds = { width: number; height: number };
export type PopupRect = PopupBounds & { x: number; y: number };
export type PopupGesture = 'move' | 'resize';

export function viewerPopupBookKey({ folder, filename, driveFileId }: {
  folder: string; filename: string; driveFileId?: string | null;
}) {
  return JSON.stringify(driveFileId ? ['drive', driveFileId] : ['local', folder, filename]);
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function edgeGap(size: number) {
  return Math.min(8, Math.floor(size / 4));
}

export function fitPopupRect(rect: PopupRect, bounds: PopupBounds, minimum: PopupBounds): PopupRect {
  const gapX = edgeGap(bounds.width);
  const gapY = edgeGap(bounds.height);
  const maxWidth = bounds.width - 2 * gapX;
  const maxHeight = bounds.height - 2 * gapY;
  const width = clamp(rect.width, Math.min(minimum.width, maxWidth), maxWidth);
  const height = clamp(rect.height, Math.min(minimum.height, maxHeight), maxHeight);
  return {
    x: clamp(rect.x, gapX, bounds.width - width - gapX),
    y: clamp(rect.y, gapY, bounds.height - height - gapY),
    width,
    height,
  };
}

// Either top corner must retain a 20 x 20 grab area, even after a viewport change.
export function popupPosition(rect: PopupRect, bounds: PopupBounds) {
  const grip = Math.min(20, bounds.width, bounds.height, rect.width, rect.height);
  return {
    x: clamp(rect.x, grip - rect.width, bounds.width - grip),
    y: clamp(rect.y, 0, bounds.height - grip),
  };
}

export function restorePopupRect(rect: PopupRect, bounds: PopupBounds, minimum: PopupBounds): PopupRect {
  const size = fitPopupRect(rect, bounds, minimum);
  return { ...size, ...popupPosition({ ...rect, width: size.width, height: size.height }, bounds) };
}

export function adjustPopupRect(rect: PopupRect, gesture: PopupGesture, dx: number, dy: number,
  bounds: PopupBounds, minimum: PopupBounds): PopupRect {
  const start = restorePopupRect(rect, bounds, minimum);
  if (gesture === 'move') {
    return restorePopupRect({ ...start, x: start.x + dx, y: start.y + dy }, bounds, minimum);
  }
  const maxWidth = Math.max(start.width, bounds.width - Math.max(start.x, edgeGap(bounds.width)) - edgeGap(bounds.width));
  const maxHeight = Math.max(start.height, bounds.height - start.y - edgeGap(bounds.height));
  return restorePopupRect({
    ...start,
    width: clamp(start.width + dx, Math.min(minimum.width, maxWidth), maxWidth),
    height: clamp(start.height + dy, Math.min(minimum.height, maxHeight), maxHeight),
  }, bounds, minimum);
}

class PopupPreference {
  private readonly listeners = new Set<() => void>();
  private rect: PopupRect | null = null;

  constructor(private readonly storageKey: string) {
    this.reload();
  }

  private reload = () => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(this.storageKey) ?? 'null') as Partial<PopupRect> | null;
      this.apply(saved && typeof saved.x === 'number' && Number.isFinite(saved.x) &&
        typeof saved.y === 'number' && Number.isFinite(saved.y) &&
        typeof saved.width === 'number' && Number.isFinite(saved.width) && saved.width > 0 &&
        typeof saved.height === 'number' && Number.isFinite(saved.height) && saved.height > 0
        ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height } : null);
    } catch { /* Storage is optional. */ }
  };

  private onStorage = (event: StorageEvent) => {
    if (event.key === this.storageKey || event.key === null) this.reload();
  };

  subscribe = (listener: () => void) => {
    if (!this.listeners.size && typeof window !== 'undefined') {
      window.addEventListener('storage', this.onStorage);
      window.addEventListener('pageshow', this.reload);
      this.reload();
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size || typeof window === 'undefined') return;
      window.removeEventListener('storage', this.onStorage);
      window.removeEventListener('pageshow', this.reload);
    };
  };

  getSnapshot = () => this.rect;

  save(rect: PopupRect) {
    try { window.localStorage.setItem(this.storageKey, JSON.stringify(rect)); } catch { /* Keep this session usable. */ }
    this.apply(rect);
  }

  private apply(rect: PopupRect | null) {
    if (rect === this.rect || (rect && this.rect && rect.x === this.rect.x && rect.y === this.rect.y &&
      rect.width === this.rect.width && rect.height === this.rect.height)) return;
    this.rect = rect;
    this.listeners.forEach((listener) => listener());
  }
}

const preferences = new Map<string, PopupPreference>();

export function getPopupPreference(kind: ViewerPopupKind, bookKey: string) {
  const key = accountScopedName(`pdfit.viewerPopup.v1:${kind}:${bookKey}`);
  let preference = preferences.get(key);
  if (!preference) {
    preference = new PopupPreference(key);
    preferences.set(key, preference);
  }
  return preference;
}
