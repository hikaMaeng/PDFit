import { accountScopedName } from './browserAccount.js';
export type ViewerPopupTextKind = 'comments' | 'clip-comment' | 'translation' | 'ocr' | 'bot';

const defaultFontSize = 14;
export const minPopupFontSize = 10;
export const maxPopupFontSize = 32;

class PopupFontSizePreference {
  private unsavedSize: number | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly key: string) {}

  getSize = (): number => {
    if (this.unsavedSize !== undefined) return this.unsavedSize;
    try {
      const size = Number(window.localStorage.getItem(this.key));
      return Number.isInteger(size) && size >= minPopupFontSize && size <= maxPopupFontSize ? size : defaultFontSize;
    } catch {
      return defaultFontSize;
    }
  };

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    const onStorage = (event: StorageEvent) => {
      if (event.key === this.key || event.key === null) {
        this.unsavedSize = undefined;
        listener();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      this.listeners.delete(listener);
      window.removeEventListener('storage', onStorage);
    };
  };

  adjust(change: -1 | 1): void {
    const size = this.getSize() + change;
    if (size < minPopupFontSize || size > maxPopupFontSize) return;
    try {
      if (size === defaultFontSize) window.localStorage.removeItem(this.key);
      else window.localStorage.setItem(this.key, String(size));
      this.unsavedSize = undefined;
    } catch {
      this.unsavedSize = size;
    }
    for (const listener of this.listeners) listener();
  }
}

const preferences = new Map<string, PopupFontSizePreference>();

export function getPopupFontSizePreference(bookKey: string, kind: ViewerPopupTextKind) {
  const key = accountScopedName(`pdfit.viewerPopupFontSize.v1:${kind}:${bookKey}`);
  let preference = preferences.get(key);
  if (!preference) {
    preference = new PopupFontSizePreference(key);
    preferences.set(key, preference);
  }
  return preference;
}
