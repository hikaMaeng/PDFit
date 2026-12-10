export interface WorkspaceCacheNamespace<K extends string, V> extends Iterable<[K, V]> {
  readonly size: number;
  get(key: K): V | undefined;
  has(key: K): boolean;
  set(key: K, value: V): this;
  delete(key: K): boolean;
  clear(): void;
  entries(): IterableIterator<[K, V]>;
  keys(): IterableIterator<K>;
  values(): IterableIterator<V>;
}

export class WorkspaceMemoryCache {
  private readonly data = new Map<string, unknown>();
  private disposed = false;

  namespace<K extends string, V>(name: string): WorkspaceCacheNamespace<K, V> {
    const prefix = name + '\0';
    const source = this;

    function* entries(): IterableIterator<[K, V]> {
      for (const [key, value] of source.data) {
        if (key.startsWith(prefix)) yield [key.slice(prefix.length) as K, value as V];
      }
    }

    return {
      get size() {
        let count = 0;
        for (const _entry of entries()) count++;
        return count;
      },
      get: (key) => source.data.get(prefix + key) as V | undefined,
      has: (key) => source.data.has(prefix + key),
      set(key, value) {
        if (!source.disposed) source.data.set(prefix + key, value);
        return this;
      },
      delete: (key) => source.data.delete(prefix + key),
      clear() {
        for (const [key] of entries()) source.data.delete(prefix + key);
      },
      entries,
      *keys() { for (const [key] of entries()) yield key; },
      *values() { for (const [, value] of entries()) yield value; },
      [Symbol.iterator]: entries,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.data.clear();
  }
}
