import { sameSnapshot } from './sameSnapshot.js';
import type { PdfInfo } from '../api/folders.js';

// Ephemeral controls belong to one mounted library surface. Consumers can
// subscribe to a derived value, e.g. matching rows rather than each key.
export class LibraryControl<T> {
  private readonly listeners = new Set<() => void>();
  private value: T;
  constructor(value: T) { this.value = value; }

  read = () => this.value;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  update = (change: (current: T) => T) => this.set(change(this.value));

  set = (value: T) => {
    if (Object.is(this.value, value)) return;
    this.value = value;
    for (const listener of this.listeners) listener();
  };
}

const normalize = (value: string) => value.normalize('NFC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();

export function folderResults(query: LibraryControl<string>, files: PdfInfo[], tags: Record<string, string[]>) {
  let index: string[] | undefined;
  let last = '';
  let rows = files;
  const read = () => {
    const next = normalize(query.read());
    if (last === next) return rows;
    last = next;
    if (!next) return rows = files;
    const searchIndex = index ??= files.map(file => {
      const assigned = tags[file.driveFileId || file.name] ?? tags[file.name] ?? [];
      return normalize(`${file.name} ${assigned.join(' ')}`);
    });
    const terms = next.split(' ');
    const matches = files.filter((_, i) => terms.every(term => searchIndex[i].includes(term)));
    if (matches.length === files.length) rows = files;
    else if (rows.length !== matches.length || matches.some((file, i) => file !== rows[i])) rows = matches;
    return rows;
  };
  return { read, subscribe: query.subscribe, hasRows: () => read().length > 0, clear: () => query.set('') };
}

export class UploadProgress {
  readonly percent = new LibraryControl(0);
  readonly phase = new LibraryControl<'uploading' | 'indexing' | 'refreshing'>('uploading');
}

// A dragged item can hover one target per kind. A late dragleave must not clear its successor.
export class LibraryDropTarget {
  private current: string | null = null;
  private readonly listeners = new Map<string, Set<() => void>>();

  isOver = (key: string) => this.current === key;

  subscribe(key: string, notify: () => void) {
    const group = this.listeners.get(key) ?? new Set<() => void>();
    this.listeners.set(key, group);
    group.add(notify);
    return () => {
      group.delete(notify);
      if (!group.size && this.listeners.get(key) === group) this.listeners.delete(key);
    };
  }

  set(key: string | null) {
    const before = this.current;
    if (before === key) return;
    this.current = key;
    if (before !== null) this.listeners.get(before)?.forEach(notify => notify());
    if (key !== null) this.listeners.get(key)?.forEach(notify => notify());
  }

  leave(key: string) {
    if (this.isOver(key)) this.set(null);
  }
}

// Refreshes can return JSON-equivalent rows and maps. Keep their reference across unchanged responses.
export function preserveLibrarySnapshot<T>(current: T, next: T): T {
  return sameSnapshot(current, next) ? current : next;
}
