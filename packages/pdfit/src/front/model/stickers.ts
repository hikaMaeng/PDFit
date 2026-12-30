import { isStickerId, parseTags, maxPngBytes, type Sticker, type StickerPages } from '../../common/protocol/stickers/index.js';
import { stickersApi } from '../api/stickers.js';
import { subscribeWindowSyncMessage } from './windowSync.js';
import { accountScopedName } from './browserAccount.js';
import type { AnnotationRect } from '../../common/protocol/annotations/index.js';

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

export function stickerTags(items: Sticker[], language: string) {
  return [...new Set(items.flatMap(item => item.tags ?? []))]
    .sort(new Intl.Collator(language, { numeric: true, sensitivity: 'base' }).compare);
}

const recentKey = () => accountScopedName('pdfit.recentStickers');
const recentLimit = 3;

function readRecent(fallback: string[] = []): string[] {
  try {
    const raw = window.localStorage.getItem(recentKey());
    if (!raw) return fallback;
    const ids: unknown = JSON.parse(raw);
    if (Array.isArray(ids)) return [...new Set(ids.filter(isStickerId))].slice(0, recentLimit);
  } catch { /* Storage may be disabled. */ }
  return fallback;
}

export class StickerPickerModel extends Observable {
  items: Sticker[] = [];
  private recentIds = readRecent();
  filter: string | null = null;
  editor: StickerEditor | null = null;
  busy = false;
  offline = false;
  failed = false;
  collapsed = false;

  constructor(private readonly api = stickersApi) { super(); }

  setCollapsed(collapsed: boolean) {
    if (this.editor || this.collapsed === collapsed) return;
    this.collapsed = collapsed;
    this.changed();
  }

  recent() {
    return this.recentIds.flatMap(id => this.items.find(item => item.id === id) ?? []);
  }

  picked(id: string, bounds: AnnotationRect | null, popup?: AnnotationRect) {
    // Include the rotation grip above the image and the delete toolbar below it.
    const covered = bounds && popup && bounds.x - 6 < popup.x + popup.width && bounds.x + bounds.width + 6 > popup.x
      && bounds.y - 34 < popup.y + popup.height && bounds.y + bounds.height + 44 > popup.y;
    if (bounds) {
      const previous = readRecent(this.recentIds);
      this.recentIds = [id, ...previous.filter(other => other !== id)].slice(0, recentLimit);
      try { window.localStorage.setItem(recentKey(), JSON.stringify(this.recentIds)); }
      catch { /* Keep the in-memory list usable. */ }
    }
    this.failed = !bounds;
    if (covered) this.collapsed = true;
    this.changed();
  }

  select(tag: string | null) {
    this.filter = tag;
    this.changed();
  }

  visible() {
    const tag = this.filter;
    return tag === null ? this.items : this.items.filter(item => item.tags?.includes(tag));
  }

  edit(item?: Sticker, remove = false) {
    if (this.busy || (remove && !item?.id.startsWith('private-'))) return;
    this.editor = new StickerEditor(() => this.changed(), item, remove);
    this.failed = false;
    this.changed();
  }

  back() {
    if (this.busy) return;
    this.editor = null;
    this.failed = false;
    this.changed();
  }

  async refresh() {
    if (this.busy) return;
    this.busy = true;
    this.failed = false;
    this.changed();
    try {
      const result = await this.api.list();
      this.items = result.stickers;
      this.offline = result.offline;
      if (!this.visible().length) this.filter = null;
    } catch { this.failed = true; }
    finally { this.busy = false; this.changed(); }
  }

  async save() {
    const editor = this.editor;
    if (!editor || this.busy || editor.reading || editor.error === 'tags') return;
    if (editor.draft.trim() && !editor.addTag(editor.draft)) return;
    this.busy = true;
    this.failed = false;
    this.changed();
    try {
      if (editor.item) {
        if (editor.remove) await this.api.remove(editor.item.id);
        else await this.api.tag(editor.item.id, editor.tags);
      } else {
        if (!editor.image) return;
        await this.api.upload(editor.image, editor.tags);
      }
      this.editor = null;
      if (this.filter && !editor.remove && !editor.tags.includes(this.filter)) this.filter = null;
    } catch { this.failed = true; }
    finally { this.busy = false; this.changed(); }
    if (!this.editor) await this.refresh();
  }
}

export class StickerEditor {
  tags: string[];
  draft = '';
  image?: Blob;
  reading = false;
  error: 'tags' | 'png' | 'paste' | null = null;
  private sequence = 0;
  constructor(private readonly changed: () => void, readonly item?: Sticker, readonly remove = false) {
    this.tags = [...(item?.tags ?? [])];
  }
  setDraft = (text: string) => {
    this.draft = text;
    if (this.error === 'tags') this.error = null;
    this.changed();
  };
  addTag = (tag: string) => {
    const next = parseTags([...new Set([...this.tags, tag.trim().normalize()])]);
    if (next) { this.tags = next; this.draft = ''; }
    this.error = next ? null : 'tags';
    this.changed();
    return !!next;
  };
  removeTag(tag: string) {
    this.tags = this.tags.filter(value => value !== tag);
    if (this.error === 'tags') this.error = null;
    this.changed();
  }
  async choose(file?: Blob) {
    const version = ++this.sequence;
    this.reading = true;
    this.error = null;
    this.image = undefined;
    this.changed();
    try {
      if (!file) {
        const source = (await navigator.clipboard.read()).find(item => item.types.includes('image/png'));
        file = await source?.getType('image/png');
      }
      if (!file || (file.type && file.type !== 'image/png') || file.size > maxPngBytes) throw Error();
      const header = new DataView(await file.slice(0, 24).arrayBuffer());
      if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
        header.getUint32(16) > 4096 || header.getUint32(20) > 4096) throw Error();
      // Preview and upload the same PNG bytes, with no canvas or background flattening.
      const bitmap = await createImageBitmap(file);
      bitmap.close();
      if (version === this.sequence) this.image = file;
    } catch { if (version === this.sequence) this.error = file ? 'png' : 'paste'; }
    finally {
      if (version === this.sequence) { this.reading = false; this.changed(); }
    }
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
    knownCounts.delete(this.id);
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
// Reuse counts across virtual list windows until a focus or annotation event invalidates them.
const knownCounts = new Map<string, number>();
const visible = new Set<BookStickers>();
const queued = new Set<BookStickers>();
let unsubscribe: (() => void) | undefined;
async function flush() {
  const batch = [...queued];
  queued.clear();
  while (batch.length) {
    const rows = batch.splice(0, 500).filter(book => visible.has(book) && !book.open).map(book => ({ book, version: ++book.versionRequested }));
    if (!rows.length) continue;
    try {
      const counts = new Map((await stickersApi.counts(rows.map(row => row.book.id))).map(row => [row.documentId, row.count]));
      for (const { book, version } of rows) {
        if (version !== book.versionRequested) continue;
        if (!visible.has(book)) continue;
        const count = counts.get(book.id) ?? 0;
        knownCounts.set(book.id, count);
        if (knownCounts.size > 500) knownCounts.delete(knownCounts.keys().next().value!);
        if (book.count === count) continue;
        book.count = count;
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
export const refreshStickerCounts = () => {
  knownCounts.clear();
  visible.forEach(schedule);
};
export function watchStickers(book: BookStickers) {
  if (!visible.size) {
    window.addEventListener('focus', refreshStickerCounts);
    unsubscribe = subscribeWindowSyncMessage<{ documentId: string; scope: string }>('document-annotations.changed', change => {
      if (change.scope !== accountScopedName('')) return;
      knownCounts.delete(change.documentId);
      visible.forEach(item => { if (item.id === change.documentId) schedule(item); });
    });
  }
  visible.add(book);
  const cached = knownCounts.get(book.id);
  if (cached === undefined) schedule(book);
  else if (cached !== book.count) { book.count = cached; book.changed(); }
  return () => {
    visible.delete(book);
    queued.delete(book);
    if (!visible.size) { knownCounts.clear(); window.removeEventListener('focus', refreshStickerCounts); unsubscribe?.(); }
  };
}
