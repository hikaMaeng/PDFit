import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import multer from 'multer';
import { Router, type Request, type Response } from 'express';
import { DestinationFileExistsError, sanitizeName, UPLOAD_STAGING_PREFIX } from '../services/filesystem.js';
import { FILE_RENAME_PATH, parseRenamePdfRequest } from '../../common/protocol/file-rename/index.js';
import { LibraryOfflineError } from '../services/libraryVolume.js';
import { LibraryFileOperationError, type LibraryFileOperations } from '../services/libraryFileOperations.js';
import type { FilesystemService } from '../services/types.js';
import type { WatcherController } from '../services/watcher.js';
import type { BookRecord, MetadataStore } from '../../shared/index.js';
import type { CoverOverrideStore } from '../covers/coverOverrideStore.js';
import { editPdfPage, PdfPageEditError } from '../pdf-page-edit/editPdfPage.js';
import { localPdfRevision, localPdfStat, openLocalPdfVersion, readLocalPdf, replaceLocalPdf } from '../pdf-page-edit/localFile.js';
import { mountPdfPageEdit } from '../pdf-page-edit/router.js';
import { parsePdfitByteRange } from './remoteFolders.js';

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
        const folder = sanitizeName(getFolderName(req as ReqWithParams));
        callback(null, filesystem.getFolderPath(folder));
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

export function createFoldersRouter(
  filesystem: FilesystemService,
  refresh?: () => Promise<void>,
  listBooks?: (folder: string) => Promise<BookRecord[]>,
  listFolderBookCounts?: () => Promise<Record<string, number>>,
  listFolderColors?: () => Promise<Record<string, string>>,
  updateFolderColor?: (folder: string, color: string) => Promise<void>,
  metadataMutation?: Pick<MetadataStore, 'purgeFile' | 'purgeFolder' | 'relocateBook' | 'commitPdfPageEdit'> & Partial<Pick<WatcherController, 'commitUpload' | 'mutateFiles'>>,
  maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES,
  notifyChange?: (event: 'folders-changed' | 'tags-changed' | 'favorites-changed' | 'bookmarks-changed') => void,
  thumbnails?: FolderThumbnailProvider,
  /** Real-book covers chosen by the user; they replace the rendered first page. */
  covers?: CoverOverrideStore,
  fileOperations?: LibraryFileOperations,
  listRecentBooks?: MetadataStore['listRecentBooks'],
): Router {
  const router = Router();
  const upload = createUpload(filesystem, (req) => req.params.name, maxUploadBytes);
  const mutateFiles = metadataMutation?.mutateFiles ?? (<T>(operation: () => Promise<T>) => operation());
  const withPaths = fileOperations?.withPaths ?? (<T>(_refs: Array<{ folder: string; filename?: string }>, operation: () => Promise<T>) => operation());

  // Folder names last seen on disk. Key: folder name; scope: this router (one library root);
  // bound: the number of directories directly under the root; replaced wholesale on every
  // successful read and kept as is while the volume is unreachable.
  let diskFolders: string[] = [];
  let diskFoldersReading = false;
  let diskFoldersCheckedAt = 0;
  const DISK_FOLDERS_MIN_INTERVAL_MS = 30_000;
  function refreshDiskFolders(): void {
    if (diskFoldersReading || Date.now() - diskFoldersCheckedAt < DISK_FOLDERS_MIN_INTERVAL_MS) return;
    diskFoldersReading = true;
    diskFoldersCheckedAt = Date.now();
    // The in-flight flag follows the real read, not the timeout, so a hung mount
    // holds at most one worker thread instead of one per attempt.
    const read = filesystem.listChildFolderNames();
    read.then((names) => { diskFolders = names; }, () => { /* volume unreachable: keep the last known list */ })
      .finally(() => { diskFoldersReading = false; });
  }

  /** A volume that is down is 503 (retry later); everything else keeps its own status. */
  const fail = (res: Response, error: unknown, status = 400) => {
    if (error instanceof LibraryOfflineError) { res.status(503).json({ error: String(error), code: error.code }); return; }
    if (error instanceof LibraryFileOperationError) { res.status(error.status).json({ error: error.message }); return; }
    res.status(status).json({ error: String(error) });
  };

  const relocateBook = (folder: string, filename: string, destination: string, newName: string) => mutateFiles(async () => {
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
    await covers?.move({ folder, filename }, { folder: destination, filename: newName }).catch((error) => {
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
        ? await fileOperations.enqueue({ folder: input.folder, filename: input.filename }, { folder: input.folder, filename: input.newName })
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
      await refresh?.();
      await fileOperations?.retry();
      res.json(await filesystem.listFolders());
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

  router.get('/', async (_req: Request, res: Response) => {
    try {
      if (!listFolderBookCounts) {
        res.json(await filesystem.listFolders());
        return;
      }

      // The folder list is answered from the database alone, so it renders the
      // same whether or not the library volume (NAS) is reachable. A synchronous
      // directory read on a dead SMB mount blocks the whole server for 30s+.
      // Folders that exist on disk but hold no indexed PDF yet come from a cache
      // that is refreshed off the request path (see refreshDiskFolders).
      const [counts, colors] = await Promise.all([listFolderBookCounts(), listFolderColors?.() ?? Promise.resolve({} as Record<string, string>)]);
      refreshDiskFolders();
      const folders: Array<{ name: string; pdfCount: number; createdAt: string; isRoot: boolean; color: string }> = [
        { name: filesystem.rootFolderName, pdfCount: counts[filesystem.rootFolderName] ?? 0, createdAt: '', isRoot: true, color: '#3b82f6' },
      ];
      const known = new Set<string>(folders.map((folder) => folder.name));
      for (const [name, pdfCount] of Object.entries(counts)) {
        if (filesystem.isRootFolder(name) || known.has(name)) continue;
        known.add(name);
        folders.push({ name, pdfCount, createdAt: '', isRoot: false, color: '#3b82f6' });
      }
      for (const name of diskFolders) {
        if (known.has(name)) continue;
        known.add(name);
        folders.push({ name, pdfCount: 0, createdAt: '', isRoot: false, color: '#3b82f6' });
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
  });

  router.patch('/:name/color', async (req: Request, res: Response) => {
    const { color } = req.body as { color?: string };
    if (!/^#[0-9a-f]{6}$/i.test(color ?? '')) { res.status(400).json({ error: 'Invalid folder color.' }); return; }
    try { await updateFolderColor?.(req.params.name, color!.toLowerCase()); notifyChange?.('folders-changed'); res.json({ ok: true }); }
    catch (error) { res.status(400).json({ error: String(error) }); }
  });

  router.post('/', async (req: Request, res: Response) => {
    const { name } = req.body as { name?: string };
    if (!name?.trim()) {
      res.status(400).json({ error: 'Folder name is required.' });
      return;
    }

    try {
      const safeName = sanitizeName(name.trim());
      await filesystem.createFolder(safeName);
      notifyChange?.('folders-changed');
      res.json({ name: safeName });
    } catch (error) {
      fail(res, error);
    }
  });

  router.patch('/:name', async (req: Request, res: Response) => {
    const { newName } = req.body as { newName?: string };
    if (!newName?.trim()) {
      res.status(400).json({ error: 'New folder name is required.' });
      return;
    }

    try {
      const safeName = sanitizeName(newName.trim());
      await withPaths([{ folder: sanitizeName(req.params.name) }, { folder: safeName }],
        () => mutateFiles(() => filesystem.renameFolder(req.params.name, safeName)));
      notifyChange?.('folders-changed');
      res.json({ name: safeName });
    } catch (error) {
      fail(res, error);
    }
  });

  router.delete('/:name', async (req: Request, res: Response) => {
    try {
      await withPaths([{ folder: sanitizeName(req.params.name) }], () => mutateFiles(async () => {
        await filesystem.deleteFolder(req.params.name);
        await metadataMutation?.purgeFolder(req.params.name);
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
      const folder = sanitizeName(req.params.name);
      const staged = new Set(files.map((file) => file.path));
      const persist = async () => {
        const books = new Map<string, BookRecord>();
        for (const file of files) {
          const filename = uploadedFilename(file);
          const stat = await filesystem.volume.run(() => fs.promises.stat(file.path));
          await filesystem.volume.run(() => fs.promises.rename(file.path, filesystem.getFilePath(folder, filename)));
          staged.delete(file.path);
          books.set(filename, { folder, filename, size: stat.size, modified_at: stat.mtime.toISOString() });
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
        res.json(books.map((book) => ({ name: book.filename, size: book.size, modifiedAt: book.modified_at })));
      } catch (error) {
        fail(res, error, 500);
      } finally {
        await Promise.allSettled([...staged].map((file) => filesystem.volume.run(() => fs.promises.unlink(file))));
      }
    },
  );

  // First-page thumbnail produced by the background thumbnail task.
  //   200 image/jpeg       the thumbnail (immutable when `v` matched, revalidated otherwise)
  //   202 {state:'queued'} not rendered yet; this request moved it to the front of the queue
  //   404 {state}          `failed` (rendering failed recently) or `missing` (no such PDF)
  //   A real-book cover the user chose wins over the rendered page. With `c` equal to
  //   its version the response is immutable; without it the client is revalidated.
  router.get('/:name/files/:filename/thumbnail', async (req: Request, res: Response) => {
    if (!thumbnails) { res.status(404).json({ error: 'Thumbnails are not enabled.' }); return; }
    const folder = decodeRouteParam(req.params.name);
    const filename = decodeRouteParam(req.params.filename);
    const override = covers ? await covers.get(folder, filename).catch(() => null) : null;
    if (override) {
      res.setHeader('Cache-Control', req.query.c === override.version ? 'public, max-age=31536000, immutable' : 'no-cache');
      res.type(override.type);
      res.sendFile(override.path, (error) => {
        if (error && !res.headersSent) res.status(404).json({ state: 'missing' });
      });
      return;
    }
    const stamp = typeof req.query.v === 'string' && THUMBNAIL_STAMP_PATTERN.test(req.query.v) ? req.query.v : null;
    const send = (filePath: string, cacheControl: string) => {
      res.setHeader('Cache-Control', cacheControl);
      res.type('image/jpeg');
      res.sendFile(filePath, (error) => {
        if (error && !res.headersSent) res.status(404).json({ state: 'missing' });
      });
    };
    try {
      // `v` is the source's modification time and size as the client knows them. A hit
      // needs no access to the library volume and can be cached for good under that URL.
      const known = stamp ? await thumbnails.find(folder, filename, stamp) : null;
      if (known) { send(known, 'public, max-age=31536000, immutable'); return; }
      const current = await thumbnails.resolve(folder, filename);
      if (current.state === 'ready') { send(current.path, 'no-cache'); return; }
      res.setHeader('Cache-Control', 'no-store');
      res.status(current.state === 'queued' ? 202 : 404).json({ state: current.state });
    } catch (error) {
      res.status(500).json({ error: String(error) });
    }
  });

  mountPdfPageEdit(router, '/:name/files/:filename/page-edit', (req) => {
    const folder = req.params.name;
    const filename = req.params.filename;
    if (!folder || folder === '.' || folder === '..' || folder !== sanitizeName(folder) ||
      filename !== sanitizeName(filename) || !/\.pdf$/i.test(filename) || /[\\\u0000]/.test(folder + filename)) {
      throw new PdfPageEditError('invalid');
    }
    const source = filesystem.getFilePath(folder, filename);
    const { volume } = filesystem;
    return {
      version: async () => localPdfRevision(await localPdfStat(volume, source)),
      save: (revision, input) => editPdfPage(
        () => readLocalPdf(volume, source, revision), input,
        (bytes, change) => withPaths([{ folder, filename }], async () => {
          let newRevision: string | undefined;
          const persist = (updateMetadata: boolean) => replaceLocalPdf(volume, source, revision, bytes, async (stat, publish) => {
            const book = { folder, filename, size: Number(stat.size), modified_at: new Date(Number(stat.mtimeMs)).toISOString() };
            const publishPdf = async () => {
              const published = await publish();
              newRevision = localPdfRevision(published);
              book.modified_at = new Date(Number(published.mtimeMs)).toISOString();
            };
            if (updateMetadata && metadataMutation?.commitPdfPageEdit) {
              await metadataMutation.commitPdfPageEdit(book, change, publishPdf);
            } else {
              await publishPdf();
            }
            return [book];
          });
          try {
            if (metadataMutation?.commitPdfPageEdit) await mutateFiles(() => persist(true));
            else if (metadataMutation?.commitUpload) await metadataMutation.commitUpload(() => persist(false));
            else await mutateFiles(() => persist(false));
          } catch (error) {
            if (!newRevision) throw error;
            console.error('[page-edit] PDF saved, metadata transaction failed:', error);
            void refresh?.().catch((failure) => console.warn('[page-edit] Library refresh failed:', failure));
          }
          if (!metadataMutation?.commitUpload || metadataMutation?.commitPdfPageEdit) {
            notifyChange?.('folders-changed');
          }
          if (input.operation !== 'replace') notifyChange?.('bookmarks-changed');
          return newRevision!;
        }),
      ),
    };
  }, (res, error) => fail(res, error, 500));

  router.get('/:name/files/:filename', async (req: Request, res: Response) => {
    const folder = sanitizeName(decodeRouteParam(req.params.name));
    const filename = sanitizeName(decodeRouteParam(req.params.filename));
    const requestedPath = path.resolve(filesystem.getFolderPath(folder), filename);
    let filePath = requestedPath;
    if (fileOperations) {
      try { filePath = await fileOperations.readablePath({ folder, filename }); }
      catch (error) { fail(res, error, 500); return; }
    }
    if (typeof req.query.pageEditRevision === 'string') {
      try {
        const { handle, stat } = await openLocalPdfVersion(filesystem.volume, filePath, req.query.pageEditRevision);
        try {
          const size = Number(stat.size);
          const rangeHeader = req.get('Range');
          const range = parsePdfitByteRange(rangeHeader, size);
          res.type('application/pdf').set({ 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-cache' });
          if (rangeHeader && !range) {
            res.set('Content-Range', `bytes */${size}`).status(416).end();
          } else {
            if (range) res.status(206).set('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
            res.set('Content-Length', String(range ? range.end - range.start + 1 : size));
            if (req.method === 'HEAD' || !size) res.end();
            else await pipeline(handle.createReadStream(range ? { start: range.start, end: range.end, autoClose: false } : { autoClose: false }), res);
          }
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (res.headersSent || res.destroyed) return;
        if (error instanceof PdfPageEditError) res.status(error.code === 'conflict' ? 409 : 404).json({ code: error.code });
        else fail(res, error, 500);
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
        res.sendFile(candidate, onError);
      }
    };
    send(filePath);
  });

  router.delete('/:name/files/:filename', async (req: Request, res: Response) => {
    try {
      const folder = sanitizeName(decodeRouteParam(req.params.name));
      const filename = sanitizeName(decodeRouteParam(req.params.filename));
      if (fileOperations) await fileOperations.enqueue({ folder, filename }, null);
      else {
        await mutateFiles(async () => {
          await filesystem.deleteFile(folder, filename);
          await metadataMutation?.purgeFile(folder, filename);
          await covers?.remove(folder, filename).catch(() => false);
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

    if (!fromFolder || !toFolder || !filename) {
      res.status(400).json({ error: 'Required parameters are missing.' });
      return;
    }

    try {
      const name = sanitizeName(filename);
      if (fileOperations) {
        await fileOperations.enqueue({ folder: sanitizeName(fromFolder), filename: name }, { folder: sanitizeName(toFolder), filename: name });
      } else if (metadataMutation?.relocateBook) {
        await relocateBook(sanitizeName(fromFolder), name, sanitizeName(toFolder), name);
      } else {
        await mutateFiles(async () => {
          await filesystem.moveFile(fromFolder, toFolder, name);
          await covers?.move({ folder: fromFolder, filename: name }, { folder: toFolder, filename: name }).catch(() => false);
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
