import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import multer from 'multer';
import { Router, type Request, type Response } from 'express';
import { DestinationFileExistsError, sanitizeName, UPLOAD_STAGING_PREFIX } from '../services/filesystem.js';
import { isFolderOrChild, isLibraryFolderPath, normalizeNewFolderName, parentLibraryFolder, type FolderInfo } from '../../common/protocol/library-folder/index.js';
import { FILE_RENAME_PATH, parseRenamePdfRequest } from '../../common/protocol/file-rename/index.js';
import { LIBRARY_VOLUME_COOLDOWN_MS, LibraryOfflineError } from '../services/libraryVolume.js';
import { LibraryFileOperationError, type LibraryFileOperations } from '../services/libraryFileOperations.js';
import type { FilesystemService } from '../services/types.js';
import type { WatcherController } from '../services/watcher.js';
import type { BookRecord, MetadataStore } from '../../shared/index.js';
import type { CoverOverride, CoverOverrideStore } from '../covers/coverOverrideStore.js';
import { editPdfPage, PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { checkViewerRevision, openReaderPdf } from '../pdf-page-edit/source.js';
import { localPdfRevision, readOpenedPdf } from '../pdf-page-edit/localFile.js';
import type { PageEditCoordinator } from '../pdf-page-edit/coordinator.js';
import { mountPdfPageEdit } from '../pdf-page-edit/router.js';
import type { PdfFileCache } from '../services/pdfFileCache.js';
import type { WorkspaceMemoryCache } from '../services/workspaceMemoryCache.js';
import type { ThumbnailValidators } from '../thumbnails/validators.js';
import { catalogCover } from '../covers/coverOverrideStore.js';
import { matchesReadTag, serveCachedPdf } from './cachedPdf.js';
import type { PdfPreviewRenderer } from '../pdf-preview/service.js';
import { parsePdfitByteRange } from './byteRange.js';
import { mountChunkRoutes } from '../pdf-chunks/router.js';
import type { ChunkService } from '../pdf-chunks/service.js';

type ReqWithParams = { params: Record<string, string> };

const DEFAULT_MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;

function uploadedFilename(file: Express.Multer.File): string {
  return sanitizeName(Buffer.from(file.originalname, 'latin1').toString('utf8'));
}

function createUpload(
  filesystem: FilesystemService,
  getFolderName: (req: ReqWithParams) => string,
  maxUploadBytes: number,
) {
  return multer({
    storage: multer.diskStorage({
      destination: (req, _file, callback) => {
        const directory = filesystem.getFolderPath(getFolderName(req as ReqWithParams));
        if (!filesystem.checkLocalPath) { callback(null, directory); return; }
        void filesystem.volume.run(() => filesystem.checkLocalPath!(directory)).then(
          () => callback(null, directory),
          (error: Error) => callback(error, directory),
        );
      },
      filename: (_req, _file, callback) => callback(null, `${UPLOAD_STAGING_PREFIX}${randomUUID()}.part`),
    }),
    fileFilter: (_req, file, callback) => {
      callback(null, path.extname(file.originalname).toLowerCase() === '.pdf');
    },
    limits: { fileSize: maxUploadBytes },
  });
}

function decodeRouteParam(value: string): string {
  let decoded = value;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) return decoded;
      decoded = next;
    } catch {
      return decoded;
    }
  }
  return decoded;
}

/** Server-generated first-page thumbnails for local library files. */
export interface FolderThumbnailProvider {
  /** Path of the thumbnail for a source stamp the client supplied, or null. Must not touch the library. */
  find(folder: string, filename: string, stamp: string): Promise<string | null>;
  /** Current thumbnail of the file, or what is happening instead. May queue generation. */
  resolve(folder: string, filename: string): Promise<{ state: 'ready'; path: string } | { state: 'queued' | 'failed' | 'missing' }>;
}

const THUMBNAIL_STAMP_PATTERN = /^\d{1,16}-\d{1,16}$/;

export type HandleLibraryUpload = (
  stage: string,
  book: BookRecord,
  persist: () => Promise<BookRecord>,
) => Promise<BookRecord | null>;

export function createFoldersRouter(
  filesystem: FilesystemService,
  refresh?: () => Promise<void>,
  listBooks?: (folder: string) => Promise<BookRecord[]>,
  listFolderBookCounts?: () => Promise<Record<string, number>>,
  listFolderColors?: () => Promise<Record<string, string>>,
  updateFolderColor?: (folder: string, color: string) => Promise<void>,
  metadataMutation?: Pick<MetadataStore, 'purgeFile' | 'purgeFolder' | 'relocateBook' | 'relocateFolder'> & Partial<Pick<WatcherController, 'commitUpload' | 'mutateFiles'>>,
  maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES,
  notifyChange?: (event: 'folders-changed' | 'tags-changed' | 'favorites-changed' | 'bookmarks-changed' | 'covers-changed') => void,
  thumbnails?: FolderThumbnailProvider,
  /** Real-book covers chosen by the user; they replace the rendered first page. */
  covers?: CoverOverrideStore,
  fileOperations?: LibraryFileOperations,
  listRecentBooks?: MetadataStore['listRecentBooks'],
  pageEdits?: PageEditCoordinator,
  pdfCache?: PdfFileCache,
  memoryCache?: WorkspaceMemoryCache,
  preview?: PdfPreviewRenderer,
  handleUpload?: HandleLibraryUpload,
  validators?: ThumbnailValidators,
  catalog?: import('../postgres/readerCatalog.js').ReaderCatalog,
  chunks?: ChunkService,
): Router {
  const router = Router();
  async function readerSource(folder: string, filename: string, revision?: string) {
    if (!catalog) return;
    const current = await catalog.book({ folder, filename });
    if (!current) throw new PdfPageEditError('missing');
    if (current.physicalRevision) throw new PdfPageEditError('busy');
    checkViewerRevision(current, revision);
    return current;
  }
  // A cold UNC open can spend over 11 s waiting for the disk and the OnOpen scan.
  // Keep the normal volume guard and its concurrency limit for all other work.
  const uncOpenMs = filesystem.booksRoot?.startsWith('\\\\') ? 16_000 : undefined;
  router.param('name', (_req, res, next, name: string) => {
    if (!isLibraryFolderPath(name)) { res.status(400).json({ error: 'Invalid folder path.' }); return; }
    next();
  });
  if (chunks) mountChunkRoutes(router, chunks);
  const upload = createUpload(filesystem, (req) => req.params.name, maxUploadBytes);
  const mutateFiles = metadataMutation?.mutateFiles ?? (<T>(operation: () => Promise<T>) => operation());
  const withPaths = fileOperations?.withPaths ?? (<T>(_refs: Array<{ folder: string; filename?: string }>, operation: () => Promise<T>) => operation());

  // Only the last known directory names are retained when the volume is unreachable.
  type FolderSnapshot = { names: Set<string>; checkedAt: number };
  const presence = memoryCache?.namespace<'last', FolderSnapshot>('folder-presence') ?? new Map<'last', FolderSnapshot>();
  const diskSnapshot = (): FolderSnapshot => presence.get('last') ?? { names: new Set(), checkedAt: 0 };
  let diskFolderChanges: Map<string, boolean> | undefined;
  const DISK_FOLDERS_MIN_INTERVAL_MS = 30_000;

  // Keep confirmed mutations visible even if an older disk read is still running.
  function setDiskFolder(name: string, present: boolean): void {
    const snapshot = diskSnapshot();
    if (present) snapshot.names.add(name);
    else snapshot.names.delete(name);
    presence.set('last', snapshot);
    diskFolderChanges?.set(name, present);
  }

  function refreshDiskFolders(): void {
    const snapshot = diskSnapshot();
    const checkedAt = Date.now();
    if (diskFolderChanges || checkedAt - snapshot.checkedAt < DISK_FOLDERS_MIN_INTERVAL_MS) return;
    const changes = new Map<string, boolean>();
    diskFolderChanges = changes;
    presence.set('last', { names: snapshot.names, checkedAt });
    // The in-flight flag follows the real read, not the timeout, so a hung mount
    // holds at most one worker thread instead of one per attempt.
    const read = filesystem.listChildFolderNames();
    read.then((names) => {
      const previous = diskSnapshot().names;
      const confirmed = new Set(names);
      for (const [name, present] of changes) {
        if (present) confirmed.add(name);
        else confirmed.delete(name);
      }
      presence.set('last', { names: confirmed, checkedAt });
      if (previous.size !== confirmed.size || [...confirmed].some((name) => !previous.has(name))) {
        notifyChange?.('folders-changed');
      }
    }, () => { /* volume unreachable: keep the last known list */ })
      .finally(() => { diskFolderChanges = undefined; });
  }

  /** A volume that is down is 503 (retry later); everything else keeps its own status. */
  const fail = (res: Response, error: unknown, status = 400) => {
    if (error instanceof LibraryOfflineError) {
      res.set('Retry-After', error.volumeFailure === 'busy' ? '1' : String(LIBRARY_VOLUME_COOLDOWN_MS / 1000));
      res.status(503).json({ error: String(error), code: error.code });
      return;
    }
    if (error instanceof LibraryFileOperationError) { res.status(error.status).json({ error: error.message }); return; }
    res.status(status).json({ error: String(error) });
  };

  const relocateBook = (folder: string, filename: string, destination: string, newName: string) => mutateFiles(async () => {
    await pageEdits?.originalReady({ folder, filename });
    if (folder !== destination || filename !== newName) await pageEdits?.originalReady({ folder: destination, filename: newName });
    const file = await filesystem.relocateFile(folder, filename, destination, newName);
    if (folder === destination && filename === newName) return file;
    let saved = file;
    try {
      saved = await metadataMutation?.relocateBook?.(folder, filename, destination, file) ?? file;
    } catch (error) {
      await filesystem.relocateFile(destination, newName, folder, filename).catch((rollbackError) => {
        console.error('[folders] file relocation rollback failed:', rollbackError);
      });
      throw error;
    }
    pdfCache?.relocate(filesystem.getFilePath(folder, filename), filesystem.getFilePath(destination, newName));
    await covers?.move({ folder, filename }, { folder: destination, filename: newName }).then((changed) => {
      if (changed) notifyChange?.('covers-changed');
    }).catch((error) => {
      console.warn('[folders] could not transfer the cover override:', error);
    });
    return saved;
  });

  router.patch(FILE_RENAME_PATH, async (req, res) => {
    const input = parseRenamePdfRequest(req.body);
    if (!input || input.driveFileId) { res.status(400).end(); return; }
    if (!fileOperations && !metadataMutation?.relocateBook) { res.status(501).end(); return; }
    try {
      const saved = fileOperations
        ? await fileOperations.enqueue({ folder: input.folder, filename: input.filename }, { folder: input.folder, filename: input.newName }, pageEdits?.originalReady)
        : await relocateBook(input.folder, input.filename, input.folder, input.newName);
      notifyChange?.('folders-changed');
      notifyChange?.('tags-changed');
      notifyChange?.('favorites-changed');
      res.json(saved);
    } catch (error) {
      fail(res, error, error instanceof DestinationFileExistsError ? 409 : 400);
    }
  });

  router.post('/refresh', async (_req: Request, res: Response) => {
    try {
      await fileOperations?.retry();
      if (catalog) return sendFolders(res);
      await refresh?.();
      const folders = await filesystem.listFolders();
      const onDisk = new Set(folders.filter((folder) => !folder.isRoot).map((folder) => folder.name));
      for (const name of diskSnapshot().names) if (!onDisk.has(name)) setDiskFolder(name, false);
      for (const name of onDisk) setDiskFolder(name, true);
      res.json(folders);
    } catch (error) {
      fail(res, error, 500);
    }
  });

  router.get('/recent-books', async (_req: Request, res: Response) => {
    if (!listRecentBooks) { res.status(501).json({ error: 'Recent books are unavailable.' }); return; }
    try {
      res.json(await listRecentBooks());
    } catch (error) {
      fail(res, error, 500);
    }
  });

  router.get('/', (_req: Request, res: Response) => sendFolders(res));

  async function sendFolders(res: Response) {
    try {
      if (!listFolderBookCounts) {
        res.json(await filesystem.listFolders());
        return;
      }

      // Empty folders have rows of their own in catalog mode.
      const [counts, colors] = await Promise.all([listFolderBookCounts(), listFolderColors?.() ?? Promise.resolve({} as Record<string, string>)]);
      if (!catalog) refreshDiskFolders();
      const folders: FolderInfo[] = [
        { name: filesystem.rootFolderName, pdfCount: counts[filesystem.rootFolderName] ?? 0, createdAt: '', isRoot: true, color: '#3b82f6' },
      ];
      const known = new Set<string>(folders.map((folder) => folder.name));
      for (const name of new Set([...Object.keys(counts), ...(catalog ? Object.keys(colors) : diskSnapshot().names)])) {
        if (!isLibraryFolderPath(name)) continue;
        const parent = parentLibraryFolder(name);
        if (parent && !known.has(parent)) {
          known.add(parent);
          folders.push({ name: parent, pdfCount: counts[parent] ?? 0, createdAt: '', isRoot: false, color: '#3b82f6', canCreateSubfolder: true });
        }
        if (known.has(name)) continue;
        known.add(name);
        folders.push({ name, pdfCount: counts[name] ?? 0, createdAt: '', isRoot: false, color: '#3b82f6',
          ...(!parent && { canCreateSubfolder: true as const }) });
      }
      folders.sort((left, right) => {
        if (left.isRoot) return -1;
        if (right.isRoot) return 1;
        return left.name.localeCompare(right.name, 'ko');
      });
      res.json(folders.map((folder) => ({ ...folder, color: colors[folder.name] ?? '#3b82f6' })));
    } catch (error) {
      res.status(500).json({ error: String(error) });
    }
  }

  router.patch('/:name/color', async (req: Request, res: Response) => {
    const { color } = req.body as { color?: string };
    if (!/^#[0-9a-f]{6}$/i.test(color ?? '')) { res.status(400).json({ error: 'Invalid folder color.' }); return; }
    try { await updateFolderColor?.(req.params.name, color!.toLowerCase()); notifyChange?.('folders-changed'); res.json({ ok: true }); }
    catch (error) { res.status(400).json({ error: String(error) }); }
  });

  router.post('/', async (req: Request, res: Response) => {
    const leaf = normalizeNewFolderName(req.body?.name);
    const parent: unknown = req.body?.parent;
    if (!leaf || (parent !== undefined && (!isLibraryFolderPath(parent) || parentLibraryFolder(parent) || filesystem.isRootFolder(parent)))) {
      res.status(400).json({ error: 'Invalid folder name.' });
      return;
    }
    const name = parent === undefined ? leaf : `${parent}/${leaf}`;

    try {
      await filesystem.createFolder(name);
      await catalog?.rememberFolders([name]);
      setDiskFolder(name, true);
      notifyChange?.('folders-changed');
      res.json({ name, pdfCount: 0, createdAt: new Date().toISOString(), isRoot: false, color: '#3b82f6',
        ...(parent === undefined && { canCreateSubfolder: true }) } satisfies FolderInfo);
    } catch (error) {
      fail(res, error);
    }
  });

  router.patch('/:name', async (req: Request, res: Response) => {
    const newName = normalizeNewFolderName(req.body?.newName);
    if (!newName) {
      res.status(400).json({ error: 'New folder name is required.' });
      return;
    }

    try {
      const folder = req.params.name;
      const parent = parentLibraryFolder(folder);
      const safeName = parent ? `${parent}/${newName}` : newName;
      await withPaths([{ folder }, { folder: safeName }], () => mutateFiles(async () => {
        await pageEdits?.readyFolder(folder);
        const records = (await covers?.list())?.filter((record) => isFolderOrChild(record.folder, folder)) ?? [];
        await filesystem.renameFolder(folder, safeName);
        const moved: Array<{ from: { folder: string; filename: string }; to: { folder: string; filename: string } }> = [];
        try {
          for (const record of records) {
            const from = { folder: record.folder, filename: record.filename };
            const to = { folder: safeName + record.folder.slice(folder.length), filename: record.filename };
            if (await covers?.move(from, to)) moved.push({ from, to });
          }
          await metadataMutation?.relocateFolder?.(folder, safeName);
          pdfCache?.relocate(filesystem.getFolderPath(folder), filesystem.getFolderPath(safeName), true);
        } catch (error) {
          for (const { from, to } of moved) {
            await covers?.move(to, from).catch((failure) => {
              console.error('[folders] cover relocation rollback failed:', failure);
            });
          }
          await filesystem.renameFolder(safeName, folder).catch((failure) => {
            console.error('[folders] folder relocation rollback failed:', failure);
          });
          throw error;
        } finally {
          if (moved.length) notifyChange?.('covers-changed');
        }
      }));
      for (const name of [...diskSnapshot().names]) {
        if (!isFolderOrChild(name, folder)) continue;
        setDiskFolder(name, false);
        setDiskFolder(safeName + name.slice(folder.length), true);
      }
      setDiskFolder(folder, false);
      setDiskFolder(safeName, true);
      notifyChange?.('folders-changed');
      notifyChange?.('tags-changed');
      notifyChange?.('favorites-changed');
      res.json({ name: safeName });
    } catch (error) {
      fail(res, error);
    }
  });

  router.delete('/:name', async (req: Request, res: Response) => {
    try {
      const folder = req.params.name;
      await withPaths([{ folder }], () => mutateFiles(async () => {
        await pageEdits?.readyFolder(folder);
        const records = (await covers?.list())?.filter((record) => isFolderOrChild(record.folder, folder)) ?? [];
        await filesystem.deleteFolder(folder);
        await pdfCache?.invalidateFolder(filesystem.getFolderPath(folder));
        for (const name of [...diskSnapshot().names]) if (isFolderOrChild(name, folder)) setDiskFolder(name, false);
        setDiskFolder(folder, false);
        await metadataMutation?.purgeFolder(folder);
        try {
          for (const record of records) await covers?.remove(record.folder, record.filename);
        } finally {
          if (records.length) notifyChange?.('covers-changed');
        }
      }));
      notifyChange?.('folders-changed');
      notifyChange?.('tags-changed');
      notifyChange?.('favorites-changed');
      res.json({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  router.get('/:name/files', async (req: Request, res: Response) => {
    if (listBooks) {
      void listBooks(req.params.name).then((books) => res.json(books.map((book) => ({
        name: book.filename, size: book.size, modifiedAt: book.modified_at,
        clipCount: book.clipCount, clipCountRevision: book.clipCountRevision,
      })))).catch((error) => res.status(404).json({ error: String(error) }));
      return;
    }
    try { res.json(await filesystem.listPdfs(req.params.name)); }
    catch (error) { fail(res, error, 404); }
  });

  router.post(
    '/:name/files',
    (req: Request, res: Response, next) => {
      upload.array('files')(req as Request, res as Response, (error) => {
        if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
          const limitMb = Math.floor(maxUploadBytes / (1024 * 1024));
          res.status(413).json({ error: `파일당 최대 업로드 용량은 ${limitMb}MB입니다.` });
          return;
        }
        next(error);
      });
    },
    async (req: Request, res: Response) => {
      const files = (req.files as Express.Multer.File[]) ?? [];
      if (files.length === 0) {
        res.status(400).json({ error: 'No PDF files selected.' });
        return;
      }
      const folder = req.params.name;
      const staged = new Set(files.map((file) => file.path));
      const persist = async () => {
        const books = new Map<string, BookRecord>();
        for (const file of files) {
          const filename = uploadedFilename(file);
          await pageEdits?.originalReady({ folder, filename });
          const destination = filesystem.getFilePath(folder, filename);
          const stat = await filesystem.volume.run(async () => {
            await filesystem.checkLocalPath?.(file.path);
            return fs.promises.stat(file.path);
          });
          const book = { folder, filename, size: stat.size, modified_at: stat.mtime.toISOString() };
          const save = async () => {
            await filesystem.volume.run(async () => {
              await filesystem.checkLocalPath?.(file.path);
              await filesystem.checkLocalPath?.(destination, true);
              await fs.promises.rename(file.path, destination);
            });
            staged.delete(file.path);
            await pdfCache?.invalidate(destination);
            return book;
          };
          const uploaded = handleUpload ? await handleUpload(file.path, book, save) : await save();
          if (uploaded) books.set(filename, uploaded);
        }
        return [...books.values()];
      };
      try {
        const books = await withPaths(files.map((file) => ({ folder, filename: uploadedFilename(file) })),
          () => metadataMutation?.commitUpload ? metadataMutation.commitUpload(persist) : persist());
        if (!metadataMutation?.commitUpload) {
          await refresh?.();
          notifyChange?.('folders-changed');
        }
        for (const book of books) chunks?.enqueue(book);
        res.json(books.map((book) => ({ name: book.filename, size: book.size, modifiedAt: book.modified_at })));
      } catch (error) {
        fail(res, error, 500);
      } finally {
        await Promise.allSettled([...staged].map((file) => filesystem.volume.run(async () => {
          await filesystem.checkLocalPath?.(file, true);
          await fs.promises.unlink(file);
        })));
      }
    },
  );

  // First-page thumbnail produced by the background thumbnail task.
  //   200 image/jpeg       the thumbnail (immutable when `v` matched, revalidated otherwise)
  //   202 {state:'queued'} not rendered yet; this request moved it to the front of the queue
  //   404 {state}          `failed` (rendering failed recently) or `missing` (no such PDF)
  //   A real-book cover the user chose wins over the rendered page. With `c` equal to
  //   its version the response is immutable; without it the client is revalidated.
  //   The catalog can name a cover whose image is not on this disk (another installation
  //   sharing the database stored it, or the file was lost). The rendered page then
  //   stands in, always revalidated, so the chosen cover returns as soon as its file does.
  router.get('/:name/files/:filename/thumbnail', async (req: Request, res: Response) => {
    if (!thumbnails) { res.status(404).json({ error: 'Thumbnails are not enabled.' }); return; }
    const folder = decodeRouteParam(req.params.name);
    const filename = decodeRouteParam(req.params.filename);
    let verified: Awaited<ReturnType<ThumbnailValidators['check']>> = null;
    const validate = (version: string) => {
      const tag = 'W/"' + createHash('sha256').update(JSON.stringify([folder, filename, version])).digest('base64url') + '"';
      res.set('ETag', tag);
      if (matchesReadTag(req, tag)) { res.status(304).end(); return true; }
      return false;
    };
    // Resolves false, with nothing written, when the image could not be sent.
    const sendOverride = (override: CoverOverride) => new Promise<boolean>((resolve) => {
      res.setHeader('Cache-Control', req.query.c === override.version ? 'public, max-age=31536000, immutable' : 'no-cache');
      if (validate('cover:' + override.version)) { resolve(true); return; }
      res.type(override.type);
      res.sendFile(override.path, { lastModified: false }, (error) => {
        if (!error || res.headersSent || res.destroyed) { resolve(true); return; }
        for (const header of ['Cache-Control', 'Content-Type', 'ETag']) res.removeHeader(header);
        resolve(false);
      });
    });
    const stamp = typeof req.query.v === 'string' && THUMBNAIL_STAMP_PATTERN.test(req.query.v) ? req.query.v : null;
    const send = (filePath: string, cacheControl: string) => {
      res.setHeader('Cache-Control', cacheControl);
      res.type('image/jpeg');
      res.sendFile(filePath, { lastModified: false }, (error) => {
        if (error && !res.headersSent) res.status(404).json({ state: 'missing' });
      });
    };
    try {
      const pending = await fileOperations?.findDestination({ folder, filename });
      if (!pending && validators && stamp) {
        verified = await validators.check(folder, filename, stamp);
        if (verified?.tag && matchesReadTag(req, verified.tag)) {
          res.status(304).set('ETag', verified.tag).end();
          return;
        }
        const current = verified;
        if (current) res.once('finish', () => {
          const tag = res.getHeader('ETag');
          if (verified === current && res.statusCode === 200 && typeof tag === 'string') current.remember(tag);
        });
      }
      let standIn = false;
      if (covers) {
        const original = pending && await covers.get(pending.source.folder, pending.source.filename);
        if (original) {
          if (await sendOverride(original)) return;
          // The move finished while we were reading: the image is at the new path now.
          const moved = await covers.get(folder, filename);
          if (moved && await sendOverride(moved)) return;
          standIn = true;
        } else {
          const override = catalog && !pending ? catalogCover(covers.root, await catalog.cover(folder, filename))
            : await covers.get(folder, filename);
          if (override) {
            if (await sendOverride(override)) return;
            standIn = true;
          }
        }
      }
      // `v` is the source's modification time and size as the client knows them. A hit
      // needs no access to the library volume and can be cached for good under that URL.
      const known = stamp && (!validators || verified || pending) ? await thumbnails.find(folder, filename, stamp) : null;
      // A stand-in is not this book's cover: never remember it or pin it in the browser.
      if (standIn) verified = null;
      if (known) {
        if (!validate('thumbnail:' + path.basename(known))) send(known, standIn ? 'no-cache' : 'public, max-age=31536000, immutable');
        return;
      }
      if (pending) {
        res.setHeader('Cache-Control', 'no-store');
        res.status(202).json({ state: 'queued' });
        return;
      }
      verified = null;
      const current = await thumbnails.resolve(folder, filename);
      if (current.state === 'ready') {
        if (!validate('thumbnail:' + path.basename(current.path))) send(current.path, 'no-cache');
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.status(current.state === 'queued' ? 202 : 404).json({ state: current.state });
    } catch (error) {
      res.status(500).json({ error: String(error) });
    }
  });

  if (pageEdits) mountPdfPageEdit(router, '/:name/files/:filename/page-edit', (req) => {
    const folder = req.params.name;
    const filename = req.params.filename;
    if (!isLibraryFolderPath(folder) ||
      filename !== sanitizeName(filename) || !/\.pdf$/i.test(filename) || /[\\\u0000]/.test(folder + filename)) {
      throw new PdfPageEditError('invalid');
    }
    const source = filesystem.getFilePath(folder, filename);
    const { volume } = filesystem;
    let physicalRevision: string;
    return {
      version: () => pageEdits.describe({ folder, filename }),
      save: (revision, input, progress) => chunks
        ? withPaths([{ folder, filename }], () => mutateFiles(() =>
          pageEdits.saveChunk(chunks, { folder, filename }, revision, input, req.get('host'), progress)))
        : editPdfPage(
          async () => {
            const current = await readerSource(folder, filename, revision);
            const opened = await openReaderPdf(filesystem, source, current, revision);
            physicalRevision = localPdfRevision(opened.stat);
            return readOpenedPdf(volume, opened);
          }, input,
          (bytes, change) => withPaths([{ folder, filename }], () => mutateFiles(() =>
            pageEdits.save({ folder, filename }, revision, bytes, change, req.get('host'), progress, physicalRevision))),
          progress,
        ),
    };
  }, (res, error) => fail(res, error, 500));

  if (preview && pageEdits) router.post('/:name/files/:filename/preview', async (req: Request, res: Response) => {
    const folder = req.params.name;
    const filename = req.params.filename;
    const { page, revision } = req.body ?? {};
    if (filename !== sanitizeName(filename) || !/\.pdf$/i.test(filename) ||
        !Number.isSafeInteger(page) || page < 1 || typeof revision !== 'string' || !/^[\w-]{1,200}$/.test(revision)) {
      res.status(400).json({ code: 'invalid' });
      return;
    }
    const abort = new AbortController();
    const onClose = () => abort.abort();
    res.once('close', onClose);
    const key = filesystem.getFilePath(folder, filename);
    const read = pdfCache?.trackRead(key);
    try {
      const image = await preview(async () => {
        await pageEdits.originalReady({ folder, filename });
        const source = await fileOperations?.readablePath({ folder, filename }, uncOpenMs) ?? key;
        const current = await readerSource(folder, filename, revision);
        const { handle, stat } = await openReaderPdf(filesystem, source, current, revision, uncOpenMs);
        return { handle, size: Number(stat.size), page };
      }, abort.signal);
      if (abort.signal.aborted) return;
      if (read && !read.isCurrent()) { res.status(409).json({ code: 'conflict' }); return; }
      if (!image) { res.set('Retry-After', '1').status(503).json({ code: 'preview-unavailable' }); return; }
      if (catalog) {
        const current = (await readerSource(folder, filename, revision))!;
        await catalog.saveCount({ folder, filename }, current.stamp, image.pageCount);
      }
      res.set({
        'Cache-Control': 'private, no-store',
        'X-Pdfit-Preview-Revision': revision,
        'X-Pdfit-Preview-Page': String(image.page),
        'X-Pdfit-Preview-Page-Count': String(image.pageCount),
        'X-Pdfit-Preview-Width': String(image.width),
        'X-Pdfit-Preview-Height': String(image.height),
        'X-Pdfit-Preview-Width-Points': String(image.widthPoints),
        'X-Pdfit-Preview-Height-Points': String(image.heightPoints),
      }).type('image/jpeg').send(Buffer.from(image.jpeg.buffer, image.jpeg.byteOffset, image.jpeg.byteLength));
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      if (error instanceof PdfPageEditError) res.status(error.code === 'conflict' ? 409 : 404).json({ code: error.code });
      else {
        fail(res, error, 503);
      }
    } finally {
      res.off('close', onClose);
      read?.close();
    }
  });

  router.get('/:name/files/:filename', async (req: Request, res: Response) => {
    const folder = req.params.name;
    const filename = sanitizeName(decodeRouteParam(req.params.filename));
    if (filesystem.checkLocalPath && (!filename || filename === '.' || filename === '..' || filename.includes('\0'))) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    try { await pageEdits?.originalReady({ folder, filename }); }
    catch (error) { fail(res, error, 503); return; }
    const requestedPath = path.resolve(filesystem.getFolderPath(folder), filename);
    if (pdfCache && /\.pdf$/i.test(filename)) {
      const key = filesystem.getFilePath(folder, filename);
      const revision = typeof req.query.pageEditRevision === 'string' ? req.query.pageEditRevision : undefined;
      try {
        const current = await readerSource(folder, filename, revision);
        const prepare = req.method === 'HEAD' && req.get('X-Pdfit-Open') === '1' && !!uncOpenMs;
        const timeoutMs = prepare || revision !== undefined ? uncOpenMs : undefined;
        const tag = current ? 'W/"' + createHash('sha256').update(current.tag).digest('base64url') + '"' : undefined;
        if (tag && current && !req.get('If-Match') && !req.get('If-Unmodified-Since')) {
          res.set({ ETag: tag, 'Cache-Control': 'private, no-cache', 'Accept-Ranges': 'bytes' });
          if (matchesReadTag(req, tag)) { res.status(304).end(); return; }
          if (req.method === 'HEAD' && !prepare && !req.get('Range') && req.query.download !== '1') {
            res.type('application/pdf').set('Content-Length', String(current.sizeBytes)).end();
            return;
          }
        }
        for (let attempt = 0; attempt < 3; attempt++) {
          const read = pdfCache.trackRead(key);
          try {
            let source: string;
            let opened: Awaited<ReturnType<typeof openReaderPdf>>;
            try {
              source = await fileOperations?.readablePath({ folder, filename }, timeoutMs) ?? requestedPath;
              opened = await openReaderPdf(filesystem, source, current, revision, timeoutMs);
            } catch (error) {
              if (error instanceof PdfPageEditError && error.code === 'missing' && attempt === 0 && fileOperations) continue;
              if (!read.isCurrent()) continue;
              if (error instanceof PdfPageEditError && error.code === 'missing') await pdfCache.invalidate(key);
              throw error;
            }
            try {
              if (await serveCachedPdf(req, res, pdfCache, key, source, opened.handle, opened.stat, read.isCurrent, filename, tag)) return;
            } finally { await opened.handle.close(); }
          } finally { read.close(); }
        }
        res.status(503).end();
      } catch (error) {
        if (res.headersSent || res.destroyed) return;
        if (error instanceof PdfPageEditError) {
          if (revision !== undefined) res.status(error.code === 'conflict' ? 409 : 404).json({ code: error.code });
          else res.status(404).json({ error: 'File not found.' });
        } else fail(res, error, 500);
      }
      return;
    }
    let filePath = requestedPath;
    if (fileOperations) {
      try { filePath = await fileOperations.readablePath({ folder, filename }); }
      catch (error) { fail(res, error, 500); return; }
    }
    const revision = typeof req.query.pageEditRevision === 'string' ? req.query.pageEditRevision : undefined;
    if (revision !== undefined || filesystem.checkLocalPath || (catalog && /\.pdf$/i.test(filename))) {
      try {
        const { handle, stat } = await openReaderPdf(filesystem, filePath, await readerSource(folder, filename, revision), revision);
        try {
          const size = Number(stat.size);
          const rangeHeader = req.get('Range');
          const range = parsePdfitByteRange(rangeHeader, size);
          if (filesystem.checkLocalPath && req.query.download === '1') {
            res.attachment(filename).type('application/octet-stream').set('X-Content-Type-Options', 'nosniff');
          } else {
            res.type(revision !== undefined || filePath !== requestedPath ? 'application/pdf' : filename);
          }
          res.set({ 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-cache' });
          if (rangeHeader && !range) {
            res.set('Content-Range', `bytes */${size}`).status(416).end();
          } else {
            if (range) res.status(206).set('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
            res.set('Content-Length', String(range ? range.end - range.start + 1 : size));
            if (req.method === 'HEAD' || !size) res.end();
            else {
              if (/\.pdf$/i.test(filename)) res.set('X-Pdfit-Cache', 'miss');
              await pipeline(handle.createReadStream(range ? { start: range.start, end: range.end, autoClose: false } : { autoClose: false }), res);
            }
          }
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (res.headersSent || res.destroyed) return;
        if (error instanceof PdfPageEditError) {
          if (revision !== undefined) res.status(error.code === 'conflict' ? 409 : 404).json({ code: error.code });
          else res.status(404).json({ error: 'File not found.' });
        } else fail(res, error, 500);
      }
      return;
    }
    // Opening a book needs the volume. The guarded probe answers 503 at once while it is
    // down, so hung reads cannot pile up on the thread pool and starve database-backed routes.
    try { await filesystem.volume.run(() => fs.promises.stat(filePath)); }
    catch (error) { if (error instanceof LibraryOfflineError) { fail(res, error); return; } /* missing file: sendFile answers 404 below */ }
    const send = (candidate: string, retry = candidate !== requestedPath) => {
      const onError = (error?: Error) => {
        // A closed tab or an aborted range read can report an error after the headers were sent.
        if (!error || res.headersSent || res.destroyed) return;
        if (retry && fileOperations) {
          void fileOperations.readablePath({ folder, filename }).then(
            (current) => send(current, false),
            (failure) => fail(res, failure, 500),
          );
        } else res.status(404).json({ error: 'File not found.' });
      };
      if (req.query.download === '1') {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.download(candidate, filename, onError);
      } else {
        if (candidate !== requestedPath) res.type('application/pdf');
        const options = /\.pdf$/i.test(filename) ? { headers: { 'X-Pdfit-Cache': 'miss' } } : {};
        res.sendFile(candidate, options, onError);
      }
    };
    send(filePath);
  });

  router.delete('/:name/files/:filename', async (req: Request, res: Response) => {
    try {
      const folder = req.params.name;
      const filename = sanitizeName(decodeRouteParam(req.params.filename));
      if (fileOperations) await fileOperations.enqueue({ folder, filename }, null, pageEdits?.originalReady);
      else {
        await mutateFiles(async () => {
          await pageEdits?.originalReady({ folder, filename });
          await filesystem.deleteFile(folder, filename);
          await pdfCache?.invalidate(filesystem.getFilePath(folder, filename));
          await metadataMutation?.purgeFile(folder, filename);
          if (await covers?.remove(folder, filename).catch(() => false)) notifyChange?.('covers-changed');
        });
      }
      notifyChange?.('folders-changed');
      notifyChange?.('tags-changed');
      notifyChange?.('favorites-changed');
      res.json({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/move', async (req: Request, res: Response) => {
    const { fromFolder, toFolder, filename } = req.body as {
      fromFolder?: string;
      toFolder?: string;
      filename?: string;
    };

    if (!isLibraryFolderPath(fromFolder) || !isLibraryFolderPath(toFolder) || !filename) {
      res.status(400).json({ error: 'Required parameters are missing.' });
      return;
    }

    try {
      const name = sanitizeName(filename);
      if (fileOperations) {
        await fileOperations.enqueue({ folder: fromFolder, filename: name }, { folder: toFolder, filename: name }, pageEdits?.originalReady);
      } else if (metadataMutation?.relocateBook) {
        await relocateBook(fromFolder, name, toFolder, name);
      } else {
        await mutateFiles(async () => {
          await filesystem.moveFile(fromFolder, toFolder, name);
          pdfCache?.relocate(filesystem.getFilePath(fromFolder, name), filesystem.getFilePath(toFolder, name));
          if (await covers?.move({ folder: fromFolder, filename: name }, { folder: toFolder, filename: name }).catch(() => false)) {
            notifyChange?.('covers-changed');
          }
          await metadataMutation?.purgeFile(fromFolder, name);
        });
        await refresh?.();
      }
      notifyChange?.('folders-changed');
      notifyChange?.('tags-changed');
      notifyChange?.('favorites-changed');
      res.json({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  return router;
}
