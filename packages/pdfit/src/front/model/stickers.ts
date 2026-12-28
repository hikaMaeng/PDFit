import { parseTags, maxPngBytes, type Sticker, type StickerPages } from '../../common/protocol/stickers/index.js';
import { stickersApi } from '../api/stickers.js';
import { subscribeWindowSyncMessage } from './windowSync.js';
import { accountScopedName } from './browserAccount.js';

export function sortedStickers<T extends Sticker>(items: T[], language: string) {
  const compare = new Intl.Collator(language, { numeric: true, sensitivity: 'base' }).compare;
  return items.map(item => ({ ...item, tags: [...(item.tags ?? [])].sort(compare) }))
    .sort((a, b) => Number(!a.tags.length) - Number(!b.tags.length)
      || compare(a.tags.join(', '), b.tags.join(', ')) || compare(a.id, b.id));
}

class Observable {
  private version = 0;
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  snapshot = () => this.version;
  changed() {
    this.version++;
    this.listeners.forEach(listener => listener());
  }
}

export class StickerPickerModel extends Observable {
  items: Sticker[] = [];
  editing: Sticker | null = null;
  busy = false;
  offline = false;
  failed = false;
  async refresh(change?: File | { id: string; input: string }) {
    if (this.busy) return;
    this.busy = true;
    this.failed = false;
    this.changed();
    try {
      let uploaded: string | undefined;
      if (change && 'input' in change) {
        const tags = parseTags(change.input.split(',').map(value => value.trim()).filter(Boolean));
        if (!tags) throw new Error('Invalid tags');
        await stickersApi.tag(change.id, tags);
      } else if (change) {
        if (change.size > maxPngBytes) throw new Error('File too large');
        uploaded = await stickersApi.upload(change);
      }
      const result = await stickersApi.list();
      this.items = result.stickers;
      this.offline = result.offline;
      this.editing = this.items.find(item => item.id === uploaded) ?? null;
    } catch { this.failed = true; }
    finally { this.busy = false; this.changed(); }
  }
  edit(item: Sticker | null) {
    this.editing = item;
    this.failed = false;
    this.changed();
  }
}

export class BookStickers extends Observable {
  pages: StickerPages[] | null = null;
  count?: number;
  open = false;
  failed = false;
  versionRequested = 0;
  constructor(readonly id: string) { super(); }
  close = () => {
    this.open = false;
    this.pages = null;
    this.changed();
  };
  show = async () => {
    this.open = true;
    this.failed = false;
    const version = ++this.versionRequested;
    this.changed();
    try {
      const pages = await stickersApi.pages(this.id);
      if (version !== this.versionRequested) return;
      if (this.open) this.pages = pages;
      this.count = pages.reduce((sum, row) => sum + row.count, 0);
    } catch { if (version === this.versionRequested) this.failed = true; }
    this.changed();
  };
}

// Batch only mounted books. Late count responses cannot replace a newer popup or viewer update.
const visible = new Set<BookStickers>();
const queued = new Set<BookStickers>();
let unsubscribe: (() => void) | undefined;
async function flush() {
  const batch = [...queued];
  queued.clear();
  while (batch.length) {
    const rows = batch.splice(0, 500).filter(book => visible.has(book)).map(book => ({ book, version: ++book.versionRequested }));
    if (!rows.length) continue;
    try {
      const counts = new Map((await stickersApi.counts(rows.map(row => row.book.id))).map(row => [row.documentId, row.count]));
      for (const { book, version } of rows) {
        if (version !== book.versionRequested) continue;
        book.count = counts.get(book.id) ?? 0;
        book.changed();
      }
    } catch { /* Keep the last count. The dialog can retry independently. */ }
  }
}
function schedule(book: BookStickers) {
  if (book.open) { void book.show(); return; }
  if (!queued.size) queueMicrotask(flush);
  queued.add(book);
}
const refresh = () => visible.forEach(schedule);
export function watchStickers(book: BookStickers) {
  if (!visible.size) {
    window.addEventListener('focus', refresh);
    unsubscribe = subscribeWindowSyncMessage<{ documentId: string; scope: string }>('document-annotations.changed', change => {
      if (change.scope === accountScopedName('')) visible.forEach(item => { if (item.id === change.documentId) schedule(item); });
    });
  }
  visible.add(book);
  schedule(book);
  return () => {
    visible.delete(book);
    queued.delete(book);
    if (!visible.size) { window.removeEventListener('focus', refresh); unsubscribe?.(); }
  };
}
