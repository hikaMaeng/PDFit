import type { FolderInfo } from '../../common/protocol/library-folder/index.js';
export type { FolderInfo } from '../../common/protocol/library-folder/index.js';

export interface PdfInfo {
  name: string;
  size: number;
  modifiedAt: string;
  driveFileId?: string;
}

/** Checks a physical path inside the caller's existing volume-guard operation. */
export type LibraryPathCheck = (target: string, allowMissing?: boolean) => Promise<void>;

export interface FilesystemService {
  booksRoot: string;
  rootFolderName: string;
  /** Guard for every disk access to the library volume; see `libraryVolume.ts`. */
  volume: import('./libraryVolume.js').LibraryVolumeGuard;
  /** Starts creating the root in the background; never waits for the volume. */
  ensureBooksRoot(): void;
  isRootFolder(name: string): boolean;
  getFolderPath(folder: string): string;
  getFilePath(folder: string, filename: string): string;
  checkLocalPath?: LibraryPathCheck;
  /** Child folder names on disk. Rejects with `LibraryOfflineError` when the volume is unreachable. */
  listChildFolderNames(): Promise<string[]>;
  listFolders(): Promise<FolderInfo[]>;
  listPdfs(folder: string): Promise<PdfInfo[]>;
  createFolder(name: string): Promise<void>;
  /** Waits for a sleeping volume. A folder that is already gone from a readable library counts as deleted. */
  deleteFolder(name: string, timeoutMs?: number): Promise<void>;
  renameFolder(oldName: string, newName: string): Promise<void>;
  deleteFile(folder: string, filename: string): Promise<void>;
  moveFile(fromFolder: string, toFolder: string, filename: string): Promise<void>;
  relocateFile(fromFolder: string, filename: string, toFolder: string, newName: string): Promise<PdfInfo>;
}
