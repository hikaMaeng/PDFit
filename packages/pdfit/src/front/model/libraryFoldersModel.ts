import { folderLibraryModel } from './folderLibraryModel.js';
import { foldersApi, type FolderInfo } from '../api/folders.js';
import { parentLibraryFolder } from '../../common/protocol/library-folder/index.js';

class LibraryFoldersModel {
  private readonly listeners = new Set<() => void>();
  private readonly deleting = new Set<string>();
  private revision = 0;
  private request = 0;
  folders: FolderInfo[] = [];
  loading = true;
  loadFailed = false;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  version = () => this.revision;

  private emit() {
    this.revision++;
    for (const listener of this.listeners) listener();
  }

  async load() {
    const request = ++this.request;
    if (this.loadFailed) {
      this.loadFailed = false;
      this.emit();
    }
    let changed = false;
    try {
      const folders = await foldersApi.list();
      if (request !== this.request) return;
      if (JSON.stringify(folders) !== JSON.stringify(this.folders)) {
        this.folders = folders;
        changed = true;
      }
    } catch (error) {
      if (request !== this.request) return;
      this.loadFailed = true;
      changed = true;
      console.warn('[folders] Could not load the folder list.', error);
    } finally {
      if (request === this.request && (changed || this.loading)) {
        this.loading = false;
        this.emit();
      }
    }
  }

  isDeleting(name: string) {
    return this.deleting.has(name);
  }

  async remove(name: string) {
    if (this.isDeleting(name) || !this.folders.some(folder => folder.name === name && !folder.isRoot)) return false;
    this.deleting.add(name);
    this.emit();
    try {
      await foldersApi.deleteConfirmed(name);
      folderLibraryModel.drop(name);
      return true;
    } finally {
      this.deleting.delete(name);
      this.emit();
      void this.load();
    }
  }

  add(folder: FolderInfo) {
    ++this.request;
    this.loading = false;
    this.loadFailed = false;
    if (!this.folders.some(({ name }) => name === folder.name)) {
      this.folders = [...this.folders, folder].sort((left, right) =>
        Number(right.isRoot) - Number(left.isRoot) || left.name.localeCompare(right.name, 'ko'));
    }
    this.emit();
  }
}

export function localFolderParent(folder: FolderInfo): string | undefined {
  return folder.driveFolderId || folder.isRoot ? undefined : parentLibraryFolder(folder.name);
}

export const libraryFoldersModel = new LibraryFoldersModel();
