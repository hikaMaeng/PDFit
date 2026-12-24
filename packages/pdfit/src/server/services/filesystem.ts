import fs from 'node:fs';
import path from 'node:path';
import { isLibraryFolderPath, parentLibraryFolder } from '../../common/protocol/library-folder/index.js';
import { createLibraryVolumeGuard, retryWhileVolumeWakes, type LibraryVolumeGuard } from './libraryVolume.js';
import type { FilesystemService, FolderInfo, LibraryPathCheck, PdfInfo } from './types.js';

/** One folder deletion, including the wait for a sleeping disk. Stays below the proxy's 90-second read timeout. */
export const FOLDER_DELETE_TIMEOUT_MS = 75_000;

export const UPLOAD_STAGING_PREFIX = '.pdfit-upload-';

export function sanitizeName(name: string): string {
  return path.basename(name).replace(/[/\?%*:|"<>]/g, '_');
}

const exists = (target: string) => fs.promises.access(target).then(() => true, (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
  throw error;
});

export class DestinationFileExistsError extends Error {
  constructor() { super('Destination file already exists.'); }
}

function isPdfFile(entry: fs.Dirent): boolean {
  return entry.isFile() && entry.name.toLowerCase().endsWith('.pdf');
}

function blockedLibraryPath(): NodeJS.ErrnoException {
  return Object.assign(new Error('Library path is unavailable.'), { code: 'ELOOP' });
}

export function createLibraryPathCheck(booksRoot: string): LibraryPathCheck {
  const root = path.resolve(booksRoot);
  return async (target, allowMissing = false) => {
    const absolute = path.resolve(target);
    const relative = path.relative(root, absolute);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw blockedLibraryPath();

    let ancestor = root;
    for (;;) {
      try {
        if (path.relative(ancestor, await fs.promises.realpath(ancestor))) throw blockedLibraryPath();
        break;
      } catch (error) {
        if (!allowMissing || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        // A dangling symlink can also make realpath return ENOENT.
        const stat = await fs.promises.lstat(ancestor).catch((failure: NodeJS.ErrnoException) => {
          if (failure.code === 'ENOENT') return null;
          throw failure;
        });
        if (stat) throw blockedLibraryPath();
        const parent = path.dirname(ancestor);
        if (parent === ancestor) throw error;
        ancestor = parent;
      }
    }

    let current = root;
    for (const segment of relative ? relative.split(path.sep) : []) {
      current = path.join(current, segment);
      const stat = await fs.promises.lstat(current).catch((error: NodeJS.ErrnoException) => {
        if (allowMissing && error.code === 'ENOENT') return null;
        throw error;
      });
      if (!stat) return;
      if (stat.isSymbolicLink()) throw blockedLibraryPath();
    }
    if (path.relative(absolute, await fs.promises.realpath(absolute).catch((error: NodeJS.ErrnoException) => {
      if (allowMissing && error.code === 'ENOENT') return absolute;
      throw error;
    }))) throw blockedLibraryPath();
  };
}

export function createFilesystemService(
  booksRoot: string,
  rootFolderName = path.basename(booksRoot),
  volume: LibraryVolumeGuard = createLibraryVolumeGuard(),
  strictLocalPaths = false,
): FilesystemService {
  const normalizedRootFolderName = sanitizeName(rootFolderName.trim()) || 'Library';
  /** Every disk access below goes through the volume guard; nothing here blocks the event loop. */
  const disk = <T>(operation: () => Promise<T>) => volume.run(operation);
  const checkLocalPath = strictLocalPaths ? createLibraryPathCheck(booksRoot) : undefined;
  const createRoot = () => disk(async () => {
    await checkLocalPath?.(booksRoot, true);
    await fs.promises.mkdir(booksRoot, { recursive: true });
  });

  function ensureBooksRoot(): void {
    // Boot must not wait for the volume; an unreachable root is created or found later.
    void createRoot().catch(() => undefined);
  }

  function getFolderPath(folder: string): string {
    if (folder === normalizedRootFolderName) return booksRoot;
    if (!isLibraryFolderPath(folder)) throw new Error('Invalid folder path.');
    return path.join(booksRoot, ...folder.split('/'));
  }

  function getFilePath(folder: string, filename: string): string {
    if (strictLocalPaths && (!filename || filename === '.' || filename === '..' || filename.includes('/') || filename.includes('\\') || filename.includes('\0'))) {
      throw blockedLibraryPath();
    }
    return path.join(getFolderPath(folder), filename);
  }

  async function listPdfsInDir(dir: string): Promise<PdfInfo[]> {
    const entries = await readDirectory(dir);
    const pdfs: PdfInfo[] = [];
    for (const entry of entries) {
      if (!isPdfFile(entry)) continue;
      const target = path.join(dir, entry.name);
      const stat = await disk(async () => {
        await checkLocalPath?.(target);
        return fs.promises.stat(target);
      });
      pdfs.push({ name: entry.name, size: stat.size, modifiedAt: stat.mtime.toISOString() });
    }
    return pdfs.sort((left, right) => left.name.localeCompare(right.name, 'ko'));
  }

  const readDirectory = (dir: string) => disk(async () => {
    await checkLocalPath?.(dir);
    return fs.promises.readdir(dir, { withFileTypes: true });
  });
  const isFolder = (entry: fs.Dirent) => entry.isDirectory() && isLibraryFolderPath(entry.name);

  async function listChildFolderNames(): Promise<string[]> {
    const names: string[] = [];
    for (const parent of (await readDirectory(booksRoot)).filter(isFolder)) {
      if (parent.name === normalizedRootFolderName) continue;
      names.push(parent.name);
      const children = await readDirectory(path.join(booksRoot, parent.name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
        throw error;
      });
      for (const child of children.filter(isFolder)) names.push(`${parent.name}/${child.name}`);
    }
    return names;
  }

  return {
    booksRoot,
    rootFolderName: normalizedRootFolderName,
    volume,
    ensureBooksRoot,
    isRootFolder(name: string): boolean {
      return name === normalizedRootFolderName;
    },
    getFolderPath,
    getFilePath,
    checkLocalPath,
    listChildFolderNames,
    listFolders: async () => {
      await createRoot();
      const rootStat = await disk(() => fs.promises.stat(booksRoot));
      const entries = await readDirectory(booksRoot);
      const rootFolder: FolderInfo = {
        name: normalizedRootFolderName,
        pdfCount: entries.filter(isPdfFile).length,
        createdAt: rootStat.birthtime.toISOString(),
        isRoot: true,
        color: '#3b82f6',
      };
      const childFolders: FolderInfo[] = [];
      for (const name of await listChildFolderNames()) {
        const folderPath = getFolderPath(name);
        const files = await readDirectory(folderPath);
        const stat = await disk(async () => {
          await checkLocalPath?.(folderPath);
          return fs.promises.stat(folderPath);
        });
        childFolders.push({ name, pdfCount: files.filter(isPdfFile).length, createdAt: stat.birthtime.toISOString(), isRoot: false, color: '#3b82f6',
          ...(!parentLibraryFolder(name) && { canCreateSubfolder: true as const }) });
      }
      childFolders.sort((left, right) => left.name.localeCompare(right.name, 'ko'));
      return [rootFolder, ...childFolders];
    },
    listPdfs: async (folder: string) => {
      const dir = getFolderPath(folder);
      if (!(await disk(async () => {
        await checkLocalPath?.(dir, true);
        return exists(dir);
      }))) throw new Error('Folder does not exist.');
      return listPdfsInDir(dir);
    },
    createFolder: (name: string) => disk(async () => {
      if (name === normalizedRootFolderName) throw new Error('The library root cannot be recreated.');
      const target = getFolderPath(name);
      await checkLocalPath?.(target, true);
      await fs.promises.mkdir(booksRoot, { recursive: true });
      const parent = parentLibraryFolder(name);
      if (parent && (parent === normalizedRootFolderName || !(await fs.promises.lstat(path.dirname(target))).isDirectory())) {
        throw new Error('Parent folder does not exist.');
      }
      try {
        await fs.promises.mkdir(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('Folder already exists.');
        throw error;
      }
    }),
    deleteFolder: async (name: string, timeoutMs = FOLDER_DELETE_TIMEOUT_MS) => {
      if (!name || name === '.' || name === '..') throw new Error('Invalid folder name.');
      if (name === normalizedRootFolderName) throw new Error('The library root cannot be deleted.');
      const target = getFolderPath(name);
      const deadline = Date.now() + timeoutMs;
      // The read-only check waits for the volume, so a timeout here cannot delete anything later.
      const present = await retryWhileVolumeWakes(() => disk(async () => {
        await checkLocalPath?.(target, true);
        if (await exists(target)) return true;
        // A missing library root is an outage or a wrong mount, not a deleted folder.
        await fs.promises.access(booksRoot);
        return false;
      }), deadline);
      // An earlier request may have removed the directory after its caller stopped waiting.
      if (!present) return;
      await retryWhileVolumeWakes(() => volume.run(
        () => fs.promises.rm(target, { recursive: true, force: true }),
        Math.max(1, deadline - Date.now()),
      ), deadline);
    },
    renameFolder: (oldName: string, newName: string) => disk(async () => {
      if ([oldName, newName].some((name) => !name || name === '.' || name === '..')) throw new Error('Invalid folder name.');
      if (oldName === normalizedRootFolderName || newName === normalizedRootFolderName) throw new Error('The library root cannot be renamed.');
      const from = getFolderPath(oldName);
      const to = getFolderPath(newName);
      await checkLocalPath?.(from, true);
      await checkLocalPath?.(to, true);
      if (!(await exists(from))) throw new Error('Source folder does not exist.');
      if (await exists(to)) throw new Error('Destination folder already exists.');
      await fs.promises.rename(from, to);
    }),
    deleteFile: (folder: string, filename: string) => disk(async () => {
      const target = getFilePath(folder, filename);
      await checkLocalPath?.(target, true);
      if (!(await exists(target))) throw new Error('File does not exist.');
      await fs.promises.rm(target);
    }),
    moveFile: (fromFolder: string, toFolder: string, filename: string) => disk(async () => {
      const src = getFilePath(fromFolder, filename);
      const destDir = getFolderPath(toFolder);
      const dest = getFilePath(toFolder, filename);
      await checkLocalPath?.(src, true);
      await checkLocalPath?.(dest, true);
      if (!(await exists(src))) throw new Error('Source file does not exist.');
      if (!(await exists(destDir))) throw new Error('Destination folder does not exist.');
      if (await exists(dest)) throw new Error('Destination file already exists.');
      await fs.promises.rename(src, dest);
    }),
    relocateFile: (fromFolder, filename, toFolder, newName) => disk(async () => {
      const source = getFilePath(fromFolder, filename);
      const target = getFilePath(toFolder, newName);
      await checkLocalPath?.(source);
      await checkLocalPath?.(target, true);
      const stat = await fs.promises.lstat(source);
      if (!stat.isFile()) throw new Error('Source is not a regular file.');
      if (source !== target) {
        if (await fs.promises.lstat(target).then(() => true, (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return false;
          throw error;
        })) {
          const directory = getFolderPath(toFolder);
          const names = fromFolder === toFolder && filename.toLowerCase() === newName.toLowerCase()
            ? await fs.promises.readdir(directory) : [];
          if (!names.includes(filename) || names.includes(newName)) throw new DestinationFileExistsError();
        }
        await fs.promises.rename(source, target);
      }
      return { name: newName, size: stat.size, modifiedAt: stat.mtime.toISOString() };
    }),
  };
}
