import { pdfitBackgroundTasksEnabled } from '../tasks/backgroundTasks.js';
import path from 'node:path';
import fs from 'node:fs/promises';
import type { PdfFileCache } from './pdfFileCache.js';
import type { LibraryFileOperation, LibraryFileOperationResult, LibraryFileOperationStore, LibraryFileRef } from '../../shared/libraryFileOperations.js';
import type { CoverOverrideRecord, CoverOverrideStore } from '../covers/coverOverrideStore.js';
import { INTERACTIVE_TASK_PRIORITY } from '../tasks/taskProtocol.js';
import type { TaskSchedulerPort } from '../tasks/taskScheduler.js';
import { sanitizeName, UPLOAD_STAGING_PREFIX } from './filesystem.js';
import { isFolderOrChild, isLibraryFolderPath } from '../../common/protocol/library-folder/index.js';
import { LibraryOfflineError } from './libraryVolume.js';
import type { FilesystemService } from './types.js';
import type { WatcherController } from './watcher.js';
import type { LibraryDiskOperation } from './libraryFileOperation.worker.js';

export class LibraryFileOperationError extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string) { super(message); }
}

export const LIBRARY_FILE_OPERATION_TASK = 'library-file-operation';

type Reservation = { folder: string; filename?: string };
const fold = (value: string) => value.normalize('NFC').toLowerCase();
const coverKey = ({ folder, filename }: LibraryFileRef) => `${folder}\u0000${filename}`;

function validPath({ folder, filename }: LibraryFileRef): boolean {
  return isLibraryFolderPath(folder)
    && filename === sanitizeName(filename) && /\.pdf$/i.test(filename) && !/[\\\u0000]/.test(folder + filename);
}

export function overlaps(left: Reservation, right: Reservation): boolean {
  const leftFolder = fold(left.folder);
  const rightFolder = fold(right.folder);
  if (left.filename === undefined && right.filename === undefined) {
    return isFolderOrChild(rightFolder, leftFolder) || isFolderOrChild(leftFolder, rightFolder);
  }
  if (left.filename === undefined) return isFolderOrChild(rightFolder, leftFolder);
  if (right.filename === undefined) return isFolderOrChild(leftFolder, rightFolder);
  return leftFolder === rightFolder && fold(left.filename) === fold(right.filename);
}

export function touches(operation: LibraryFileOperation, ref: Reservation): boolean {
  return overlaps(operation.source, ref) || (operation.destination !== null && overlaps(operation.destination, ref));
}

function isMissingLibraryPath(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP';
}

function toDiskOperation(operation: LibraryFileOperation, filesystem: FilesystemService): LibraryDiskOperation {
  const source = filesystem.getFilePath(operation.source.folder, operation.source.filename);
  const destination = operation.destination && filesystem.getFilePath(operation.destination.folder, operation.destination.filename);
  return {
    source, destination,
    staging: path.join(path.dirname(source), `${UPLOAD_STAGING_PREFIX}${operation.id}.part`),
    size: operation.size, modifiedAt: operation.modifiedAt,
    ...(filesystem.checkLocalPath && { libraryRoot: filesystem.booksRoot }),
  };
}

export function createLibraryFileOperations(
  store: LibraryFileOperationStore,
  filesystem: FilesystemService,
  watcher: WatcherController,
  scheduler: TaskSchedulerPort,
  covers?: CoverOverrideStore,
  cache?: PdfFileCache,
  onPhysicalSourceChange?: () => void,
  deferPathChecks = false,
  afterSettlement?: () => Promise<void>,
) {
  const cacheKey = ({ folder, filename }: LibraryFileRef) => filesystem.getFilePath(folder, filename);
  const checkLocalPath = filesystem.checkLocalPath;
  const checkPaths = async (targets: string[], timeoutMs?: number): Promise<void> => {
    if (!checkLocalPath) return;
    await filesystem.volume.run(async () => {
      for (const target of targets) await checkLocalPath(target, true);
    }, timeoutMs);
  };
  const reservations = new Set<Reservation[]>();
  const plannedTask = (operation: LibraryFileOperation) => ({ key: operation.id, payload: operation, priority: INTERACTIVE_TASK_PRIORITY });

  scheduler.register<LibraryFileOperation, LibraryFileOperationResult>({
    type: LIBRARY_FILE_OPERATION_TASK,
    exclusiveGroup: LIBRARY_FILE_OPERATION_TASK,
    claim: store.claim && (task => store.claim!(task.payload.id)),
    script: new URL('./libraryFileOperation.worker.js', import.meta.url),
    async plan() { return (await store.list()).map(plannedTask); },
    async prepare({ payload }) {
      if (filesystem.volume.isOffline()) throw new LibraryOfflineError();
      const operation = toDiskOperation(payload, filesystem);
      await checkPaths(operation.destination ? [operation.source, operation.staging, operation.destination] : [operation.source, operation.staging]);
      return operation;
    },
    async onSettled({ payload }, outcome) {
      onPhysicalSourceChange?.();
      if (!outcome.ok) {
        await store.fail(payload.id, outcome.error.message);
        console.warn(`[library-file-operation] ${payload.id}: ${outcome.error.message}`);
        return;
      }
      if (outcome.result.status === 'applied') {
        const { source, destination } = payload;
        try {
          if (destination) await covers?.move(source, destination);
          else await covers?.remove(source.folder, source.filename);
        } catch (error) {
          await store.fail(payload.id, String(error));
          throw error;
        }
      }
      await watcher.mutateIndex(async () => {
        await store.finish(payload, outcome.result);
        if (payload.destination && outcome.result.status !== 'applied') {
          if (outcome.result.status === 'restore') cache?.relocate(cacheKey(payload.destination), cacheKey(payload.source));
          else await cache?.invalidate(cacheKey(payload.destination));
        }
      });
      await afterSettlement?.().catch(error => console.warn('[library-file-operation] Cleanup deferred', error.name));
      if (covers) watcher.bus.emit('change', 'covers-changed');
      if (outcome.result.status !== 'applied') {
        console.warn(`[library-file-operation] ${payload.id}: synchronized the original path (${outcome.result.status})`);
        for (const event of ['folders-changed', 'tags-changed', 'favorites-changed']) watcher.bus.emit('change', event);
      }
    },
  });

  return {
    async enqueue(source: LibraryFileRef, destination: LibraryFileRef | null, recover?: (ref: LibraryFileRef) => Promise<void>) {
      if (!validPath(source) || (destination && !validPath(destination))) {
        throw new LibraryFileOperationError(400, 'The PDF path is invalid.');
      }
      const result = await watcher.mutateIndex(async () => {
        const busy = [...reservations].some((refs) => refs.some((ref) => overlaps(source, ref) || (destination && overlaps(destination, ref))));
        if (busy) throw new LibraryFileOperationError(409, 'A file operation is already using this path.');
        await recover?.(source);
        if (destination && (source.folder !== destination.folder || source.filename !== destination.filename)) await recover?.(destination);
        try {
          if (!deferPathChecks) await checkPaths(destination ? [cacheKey(source), cacheKey(destination)] : [cacheKey(source)]);
        } catch (error) {
          if (!isMissingLibraryPath(error)) throw error;
          throw new LibraryFileOperationError(404, 'File path is unavailable.');
        }
        const queued = await store.enqueue(source, destination);
        if (!destination) await cache?.invalidate(cacheKey(source));
        else if (queued.operation) cache?.relocate(cacheKey(source), cacheKey(destination));
        return queued;
      });
      if (result.operation) {
        if (covers) watcher.bus.emit('change', 'covers-changed');
        scheduler.submit(LIBRARY_FILE_OPERATION_TASK, plannedTask(result.operation));
      }
      return result.file;
    },
    async withPaths<T>(refs: Reservation[], operation: () => Promise<T>): Promise<T> {
      await watcher.mutateIndex(async () => {
        if ([...reservations].some((held) => held.some((ref) => refs.some((candidate) => overlaps(ref, candidate))))) {
          throw new LibraryFileOperationError(409, 'A file operation is already using this path.');
        }
        if ((await store.list()).some((pending) => refs.some((ref) => touches(pending, ref)))) {
          throw new LibraryFileOperationError(409, 'A pending file operation is using this path.');
        }
        reservations.add(refs);
      });
      try { return await operation(); }
      finally { reservations.delete(refs); }
    },
    async retry() {
      // The backlog belongs to the process that plans. Another one would repeat its file operations.
      if (!pdfitBackgroundTasksEnabled()) return;
      for (const operation of await store.list()) scheduler.submit(LIBRARY_FILE_OPERATION_TASK, plannedTask(operation));
    },
    async status() {
      const operations = await store.list();
      return { pending: operations.length, failures: operations.filter((operation) => operation.lastError)
        .slice(0, 20).map(({ id, lastError }) => ({ id, error: lastError })) };
    },
    findDestination: (ref: LibraryFileRef) => store.findDestination(ref),
    async listCoverOverrides(): Promise<CoverOverrideRecord[]> {
      if (!covers) return [];
      const operations = await store.list();
      const records = new Map((await covers.list()).map((record) => [coverKey(record), record]));
      for (const { source, destination } of operations) {
        const original = records.get(coverKey(source));
        records.delete(coverKey(source));
        if (original && destination) records.set(coverKey(destination), { ...original, ...destination });
      }
      return [...records.values()];
    },
    async readablePath(ref: LibraryFileRef, timeoutMs?: number): Promise<string> {
      const operation = await (cache && store.findForRead ? store.findForRead(ref) : store.findDestination(ref));
      if (operation && !operation.destination) throw new LibraryFileOperationError(404, 'File not found.');
      const direct = filesystem.getFilePath(ref.folder, ref.filename);
      if (!operation) {
        await checkPaths([direct], timeoutMs).catch((error: unknown) => {
          if (!isMissingLibraryPath(error)) throw error;
          throw new LibraryFileOperationError(404, 'File not found.');
        });
        return direct;
      }
      const { source, staging, size, modifiedAt } = toDiskOperation(operation, filesystem);
      for (const candidate of [direct, source, staging, direct]) {
        const stat = await filesystem.volume.run(async () => {
          await checkLocalPath?.(candidate);
          return fs.lstat(candidate);
        }, timeoutMs).catch((error: unknown) => {
          if (isMissingLibraryPath(error)) return null;
          throw error;
        });
        if (stat?.isFile() && stat.size === size && stat.mtime.getTime() === Date.parse(modifiedAt)) return candidate;
      }
      throw new LibraryFileOperationError(404, 'File not found.');
    },
  };
}

export type LibraryFileOperations = ReturnType<typeof createLibraryFileOperations>;
