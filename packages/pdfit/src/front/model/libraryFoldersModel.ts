import { foldersApi, type FolderInfo } from '../api/folders.js';
import { parentLibraryFolder } from '../../common/protocol/library-folder/index.js';

class LibraryFoldersModel {
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private request = 0;
  folders: FolderInfo[] = [];
  loading = true;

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
    try {
      const folders = await foldersApi.list();
      if (request !== this.request) return;
      if (JSON.stringify(folders) !== JSON.stringify(this.folders)) {
        this.folders = folders;
        this.emit();
      }
    } catch (error) {
      console.warn('[folders] Could not load the folder list.', error);
    } finally {
      if (request === this.request && this.loading) {
        this.loading = false;
        this.emit();
      }
    }
  }

  add(folder: FolderInfo) {
    ++this.request;
    this.loading = false;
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
