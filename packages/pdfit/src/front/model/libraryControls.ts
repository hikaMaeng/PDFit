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
