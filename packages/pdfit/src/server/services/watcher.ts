import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { UPLOAD_STAGING_PREFIX } from './filesystem.js';
import { createLibraryVolumeGuard, type LibraryVolumeGuard } from './libraryVolume.js';
import type { PdfFileCache } from './pdfFileCache.js';
import { touches } from './libraryFileOperations.js';
import { isLibraryFolderPath, parentLibraryFolder } from '../../common/protocol/library-folder/index.js';
import type { BookRecord, MetadataStore } from '../../shared/index.js';

export interface WatcherController {
  bus: EventEmitter;
  start(): void;
  refresh(): Promise<void>;
  commitUpload(persist: () => Promise<BookRecord[]>): Promise<BookRecord[]>;
  mutateFiles<T>(operation: () => Promise<T>): Promise<T>;
  mutateIndex<T>(operation: () => Promise<T>): Promise<T>;
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export function createWatcher(options: {
  booksRoot: string;
  rootFolderName: string;
  resolveFolderPath: (folder: string) => string;
  metadataStore: MetadataStore;
  watchDirectories?: boolean;
  catalogOnly?: boolean;
  /** Every disk access goes through it so a dead mount cannot hang the server. */
  volume?: LibraryVolumeGuard;
  pdfCache?: PdfFileCache;
}): WatcherController {
  const { booksRoot, rootFolderName, metadataStore, pdfCache } = options;
  const volume = options.volume ?? createLibraryVolumeGuard();
  const stat = (target: string) => volume.run(() => fs.promises.stat(target)).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  const bus = new EventEmitter();
  const dirWatchers = new Map<string, fs.FSWatcher>();
  let indexWrites = Promise.resolve();
  let fileWrites = Promise.resolve();
  let activeScan: AbortController | undefined;
  let refreshing: Promise<void> | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;

  function queueIndexWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = indexWrites.then(operation);
    indexWrites = result.then(() => undefined, () => undefined);
    return result;
  }

  function mutateIndex<T>(operation: () => Promise<T>): Promise<T> {
    activeScan?.abort();
    return queueIndexWrite(operation);
  }

  function mutateFiles<T>(operation: () => Promise<T>): Promise<T> {
    activeScan?.abort();
    const result = fileWrites.then(async () => {
      await indexWrites;
      return operation();
    });
    fileWrites = result.then(() => undefined, () => undefined);
    return result;
  }

  function scheduleRefresh(): void {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void refresh().catch((error) => console.warn('[watcher] background library refresh failed:', error));
    }, 500);
    refreshTimer.unref();
  }

  async function commitUpload(persist: () => Promise<BookRecord[]>): Promise<BookRecord[]> {
    // The Free upload response and change events follow the index commit. See apps/pdfit/docs/api.md#server-routes.
    try {
      const books = await mutateFiles(async () => {
        const uploaded = await persist();
        await mutateIndex(() => metadataStore.syncBooks(uploaded));
        return uploaded;
      });
      bus.emit('change', 'folders-changed');
      bus.emit('change', 'tags-changed');
      return books;
    } finally {
      // A scan can also recover already-persisted files after an indexing error.
      if (!options.catalogOnly && !refreshing) scheduleRefresh();
    }
  }

  function closeWatcher(dir: string): void {
    const watcher = dirWatchers.get(dir);
    if (watcher) {
      try {
        watcher.close();
      } catch {
        // ignore close races
      }
      dirWatchers.delete(dir);
    }
  }

  function watchDir(dir: string): void {
    if (options.watchDirectories === false || dirWatchers.has(dir)) {
      return;
    }

    try {
      const watcher = fs.watch(dir, { persistent: false }, (event, name) => {
        if (event !== 'rename' || !name || (name.startsWith(UPLOAD_STAGING_PREFIX) && name.endsWith('.part'))) {
          return;
        }
        void handleChange(dir, name).catch((error) => console.warn('[watcher] file change failed:', error));
      });

      watcher.on('error', () => closeWatcher(dir));
      dirWatchers.set(dir, watcher);
    } catch (error) {
      console.warn(`[watcher] failed to watch ${dir}:`, error);
    }
  }

  async function handleChange(dir: string, name: string): Promise<void> {
    const relative = path.relative(booksRoot, dir).split(path.sep).join('/');
    const folder = relative || rootFolderName;
    const child = relative ? `${relative}/${name}` : name;
    const canContainFolder = isLibraryFolderPath(child) && child !== rootFolderName;
    const fullPath = path.join(dir, name);
    const watchedFolder = dirWatchers.has(fullPath);
    const isPdf = !watchedFolder && name.toLowerCase().endsWith('.pdf');
    if (!canContainFolder && !isPdf) return;
    // A volume that cannot answer is not evidence that the file is gone: change events
    // from a flapping mount must never purge database rows.
    if (volume.isOffline()) return;
    const entry = await stat(fullPath);
    if (volume.isOffline()) return;

    if (entry) {
      if (canContainFolder && entry.isDirectory()) {
        watchDir(fullPath);
        bus.emit('change', 'folders-changed');
        scheduleRefresh();
      }
      return;
    }

    const removed = await mutateFiles(async () => {
      // A file can be replaced by a completed upload while this event waits.
      if (volume.isOffline() || await stat(fullPath) || volume.isOffline()) return false;
      return mutateIndex(async () => {
        const ref = isPdf ? { folder, filename: name } : { folder: child };
        if ((await metadataStore.libraryFileOperations?.list())?.some((operation) => touches(operation, ref))) return false;
        if (isPdf) {
          await pdfCache?.invalidate(fullPath);
          await metadataStore.purgeFile(folder, name);
        } else {
          await pdfCache?.invalidateFolder(fullPath);
          for (const watched of dirWatchers.keys()) {
            if (watched === fullPath || watched.startsWith(fullPath + path.sep)) closeWatcher(watched);
          }
          await metadataStore.purgeFolder(child);
        }
        await metadataStore.purgeOrphanTags();
        return true;
      });
    });
    if (!removed) return;
    bus.emit('change', 'folders-changed');
    bus.emit('change', 'tags-changed');
    bus.emit('change', 'favorites-changed');
  }

  async function scanBooks(signal: AbortSignal, snapshot?: Map<string, fs.BigIntStats>): Promise<BookRecord[]> {
    const books: BookRecord[] = [];
    const readDir = async (dir: string) => {
      signal.throwIfAborted();
      const entries = await volume.run(() => fs.promises.readdir(dir, { withFileTypes: true }));
      signal.throwIfAborted();
      watchDir(dir);
      return entries;
    };
    // Every read here is asynchronous: a dead network mount must fail this call,
    // not freeze the event loop for everyone else. An unreachable root rejects
    // before anything is written, so an offline volume never looks like an empty library.
    const rootEntries = await readDir(booksRoot);
    const collect = async (folder: string, dir: string, entries: fs.Dirent[]) => {
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.pdf')) continue;
        signal.throwIfAborted();
        const source = path.join(dir, entry.name);
        const info = await volume.run(() => fs.promises.stat(source, { bigint: true })).catch((error: unknown) => {
          if (isMissing(error)) return null;
          throw error;
        });
        if (!info?.isFile()) continue;
        snapshot?.set(source, info);
        books.push({ folder, filename: entry.name, size: Number(info.size), modified_at: new Date(Math.round(Number(info.mtimeNs) / 1e6)).toISOString() });
      }
    };
    await collect(rootFolderName, booksRoot, rootEntries);
    const collectFolders = async (entries: fs.Dirent[], parent?: string) => {
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const folder = parent ? `${parent}/${entry.name}` : entry.name;
        if (folder === rootFolderName || !isLibraryFolderPath(folder)) continue;
        const dir = options.resolveFolderPath(folder);
        let children: fs.Dirent[];
        try { children = await readDir(dir); }
        catch (error) { if (isMissing(error)) continue; throw error; }
        await collect(folder, dir, children);
        if (!parentLibraryFolder(folder)) await collectFolders(children, folder);
      }
    };
    await collectFolders(rootEntries);
    signal.throwIfAborted();
    return books;
  }

  async function refreshIndex(): Promise<void> {
    for (;;) {
      const pendingFiles = fileWrites;
      const pendingIndex = indexWrites;
      await Promise.all([pendingFiles, pendingIndex]);
      if (pendingFiles !== fileWrites || pendingIndex !== indexWrites) continue;
      const controller = new AbortController();
      activeScan = controller;
      const { signal } = controller;
      try {
        const snapshot = pdfCache && new Map<string, fs.BigIntStats>();
        const books = await scanBooks(signal, snapshot);
        await queueIndexWrite(async () => {
          signal.throwIfAborted();
          await metadataStore.syncBooks(books);
          if (pdfCache && snapshot) {
            const ignored = new Set<string>();
            for (const { source, destination } of await metadataStore.libraryFileOperations?.list() ?? []) {
              for (const ref of destination ? [source, destination] : [source]) {
                ignored.add(path.join(options.resolveFolderPath(ref.folder), ref.filename));
              }
            }
            signal.throwIfAborted();
            await pdfCache.reconcile(snapshot, ignored);
          }
        });
        signal.throwIfAborted();
        bus.emit('change', 'folders-changed');
        bus.emit('change', 'tags-changed');
        return;
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        activeScan = undefined;
      }
    }
  }

  function refresh(): Promise<void> {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = undefined;
    refreshing ??= refreshIndex().finally(() => { refreshing = undefined; });
    return refreshing;
  }

  return {
    bus,
    refresh,
    commitUpload,
    mutateFiles,
    mutateIndex,
    start() {
      // Startup must never scan or synchronize the library. Watch only the
      // root so newly-created folders can be discovered; existing folder
      // watchers are attached during the explicit refresh operation.
      // The existence probe is asynchronous so an unreachable volume cannot stall boot.
      void stat(booksRoot).then((entry) => { if (entry?.isDirectory()) watchDir(booksRoot); }).catch(() => {});
    },
  };
}
