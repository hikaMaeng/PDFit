import { uiText } from '../i18n/uiText.js';
import type { PdfInfo } from '../api/folders.js';
import { foldersApi } from '../api/folders.js';
import { tagsApi } from '../api/tags.js';
import { subscribeLibraryFileMutations } from './libraryMutationEvents.js';
import { subscribeTagDetailsChanges } from './tagDetailsEvents.js';
import { isFolderOrChild } from '../../common/protocol/library-folder/index.js';

export interface FolderLibraryState {
  files: PdfInfo[];
  fileTags: Record<string, string[]>;
  isRootFolder: boolean;
  loading: boolean;
  error: string | null;
  filesLoaded: boolean;
  tagsLoaded: boolean;
}

export function fileIdentity(filename: string, driveFileId?: string): string {
  return driveFileId || filename;
}

type Listener = () => void;

function samePdf(left: PdfInfo, right: PdfInfo): boolean {
  return left.name === right.name && left.size === right.size && left.modifiedAt === right.modifiedAt
    && left.uploadedAt === right.uploadedAt && left.driveFileId === right.driveFileId
    && left.clipCount === right.clipCount && left.clipCountRevision === right.clipCountRevision;
}

function sameTags(left: string[] | undefined, right: string[]): boolean {
  return left?.length === right.length && right.every((tag, index) => tag === left[index]);
}

class FolderModel {
  private version = 0;
  private readonly listeners = new Set<Listener>();
  private filesRequest: Promise<void> | null = null;
  private tagsRequest: Promise<void> | null = null;
  private fileRevision = 0;
  private tagRevision = 0;

  readonly state: FolderLibraryState = {
    files: [],
    fileTags: {},
    isRootFolder: false,
    loading: false,
    error: null,
    filesLoaded: false,
    tagsLoaded: false,
  };

  private hasFileSnapshot = false;

  constructor(readonly folderName: string) {}

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  private emit(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  async ensure(): Promise<void> {
    if (!this.state.filesLoaded && !this.filesRequest) {
      this.filesRequest = this.loadFiles();
    }
    if (this.state.filesLoaded && !this.state.error && !this.state.tagsLoaded && !this.tagsRequest) {
      this.tagsRequest = this.loadTags();
    }
    await this.filesRequest;
  }

  async refresh(): Promise<void> {
    this.invalidateFiles();
    if (this.filesRequest) await this.filesRequest;
    await this.ensure();
  }

  invalidateFiles(): void {
    if (!this.state.filesLoaded && !this.filesRequest && !this.state.tagsLoaded && !this.tagsRequest) return;
    this.fileRevision += 1;
    this.tagRevision += 1;
    this.state.filesLoaded = false;
    this.state.tagsLoaded = false;
    this.emit();
  }

  invalidateTags(): void {
    if (!this.state.tagsLoaded && !this.tagsRequest) return;
    this.tagRevision += 1;
    this.state.tagsLoaded = false;
    this.emit();
  }

  removeFile(filename: string, driveFileId?: string): void {
    const identity = fileIdentity(filename, driveFileId);
    const next = this.state.files.filter((file) => fileIdentity(file.name, file.driveFileId) !== identity);
    const tagged = Object.prototype.hasOwnProperty.call(this.state.fileTags, identity);
    if (next.length === this.state.files.length && !tagged) return;
    if (next.length !== this.state.files.length) {
      if (this.filesRequest) this.fileRevision += 1;
      this.state.files = next;
    }
    if (tagged) {
      if (this.tagsRequest) this.tagRevision += 1;
      const tags = { ...this.state.fileTags };
      delete tags[identity];
      this.state.fileTags = tags;
    }
    this.emit();
  }

  upsertFile(file: PdfInfo): void {
    const identity = fileIdentity(file.name, file.driveFileId);
    const index = this.state.files.findIndex((current) => fileIdentity(current.name, current.driveFileId) === identity);
    if (index >= 0 && samePdf(this.state.files[index], file)) return;
    if (this.filesRequest) this.fileRevision += 1;
    const files = [...this.state.files];
    if (index < 0) files.push(file);
    else files[index] = file;
    this.state.files = files;
    this.emit();
  }

  renameFile(filename: string, file: PdfInfo): void {
    const previous = this.state.files.find((entry) => entry.name === filename && (!file.driveFileId || file.driveFileId === entry.driveFileId));
    const oldIdentity = fileIdentity(filename, file.driveFileId);
    const newIdentity = fileIdentity(file.name, file.driveFileId);
    const tags = this.state.fileTags[oldIdentity] ?? this.state.fileTags[filename];
    if (!previous && !tags) return;
    if (tags && oldIdentity !== newIdentity) {
      if (this.tagsRequest) this.tagRevision += 1;
      const fileTags = { ...this.state.fileTags, [newIdentity]: tags };
      delete fileTags[oldIdentity];
      this.state.fileTags = fileTags;
    }
    if (previous) {
      if (this.filesRequest) this.fileRevision += 1;
      this.state.files = this.state.files.map((entry) => entry === previous ? { ...entry, ...file } : entry);
    }
    this.emit();
  }

  addTag(filename: string, tag: string, driveFileId?: string): void {
    const identity = fileIdentity(filename, driveFileId);
    const current = this.state.fileTags[identity] ?? [];
    if (current.includes(tag)) return;
    if (this.tagsRequest) this.tagRevision += 1;
    this.state.fileTags = { ...this.state.fileTags, [identity]: [...current, tag] };
    this.emit();
  }

  removeTag(filename: string, tag: string, driveFileId?: string): void {
    const identity = fileIdentity(filename, driveFileId);
    const current = this.state.fileTags[identity] ?? [];
    if (!current.includes(tag)) return;
    if (this.tagsRequest) this.tagRevision += 1;
    this.state.fileTags = { ...this.state.fileTags, [identity]: current.filter((item) => item !== tag) };
    this.emit();
  }

  private async loadFiles(): Promise<void> {
    const revision = this.fileRevision;
    const loading = !this.hasFileSnapshot;
    if (this.state.loading !== loading || this.state.error !== null) {
      this.state.loading = loading;
      this.state.error = null;
      this.emit();
    }
    try {
      const files = await foldersApi.listFiles(this.folderName);
      if (revision !== this.fileRevision) return;
      const previous = this.state.files;
      if (files.length !== previous.length || files.some((file, index) => !samePdf(previous[index], file))) {
        const byId = new Map(previous.map((file) => [fileIdentity(file.name, file.driveFileId), file]));
        this.state.files = files.map((file) => {
          const current = byId.get(fileIdentity(file.name, file.driveFileId));
          return current && samePdf(current, file) ? current : file;
        });
      }
      this.state.filesLoaded = true;
      this.hasFileSnapshot = true;
      this.state.loading = false;
      this.emit();
      if (!this.state.tagsLoaded && !this.tagsRequest) {
        this.tagsRequest = this.loadTags();
      }
    } catch (error) {
      if (revision !== this.fileRevision) return;
      this.state.loading = false;
      this.state.error = error instanceof Error ? error.message : uiText("로드 실패");
      this.state.filesLoaded = true;
      this.emit();
    } finally {
      this.filesRequest = null;
      if (revision !== this.fileRevision) this.emit();
    }
  }

  private async loadTags(): Promise<void> {
    const revision = this.tagRevision;
    try {
      const [tagMap, isRootFolder] = await Promise.all([
        tagsApi.listForFolder(this.folderName),
        foldersApi.isRoot(this.folderName),
      ]);
      if (revision !== this.tagRevision) return;
      const previous = this.state.fileTags;
      const keys = Object.keys(tagMap);
      if (keys.length !== Object.keys(previous).length || keys.some((key) => !sameTags(previous[key], tagMap[key]))) {
        this.state.fileTags = Object.fromEntries(keys.map((key) => [
          key,
          sameTags(previous[key], tagMap[key]) ? previous[key] : tagMap[key],
        ]));
      }
      this.state.isRootFolder = isRootFolder;
      this.state.tagsLoaded = true;
      this.emit();
    } catch {
      // Keep the current map and retry on the next explicit invalidation.
      if (revision === this.tagRevision) this.state.tagsLoaded = true;
    } finally {
      this.tagsRequest = null;
      if (revision !== this.tagRevision) this.emit();
    }
  }
}

class FolderLibraryModel {
  private readonly folders = new Map<string, FolderModel>();

  constructor() {
    if (typeof window !== 'undefined') subscribeTagDetailsChanges(({ previousName, name }) => {
      if (previousName !== name) this.invalidateTags();
    });
    // A change made outside the page, by the librarian, has no optimistic update to show it.
    if (typeof window !== 'undefined') window.addEventListener('book-tags-changed', () => this.invalidateTags());
    subscribeLibraryFileMutations((mutation) => {
      const model = this.folders.get(mutation.folder);
      if (!model) return;
      if (mutation.kind === 'remove') model.removeFile(mutation.filename, mutation.driveFileId);
      else if (mutation.kind === 'rename') model.renameFile(mutation.filename, mutation.file);
      else model.upsertFile(mutation.file);
    });
  }

  get(folderName: string): FolderModel {
    let model = this.folders.get(folderName);
    if (!model) {
      model = new FolderModel(folderName);
      this.folders.set(folderName, model);
    }
    return model;
  }

  invalidateFiles(folderNames?: Iterable<string>): void {
    if (folderNames) {
      for (const folderName of folderNames) this.folders.get(folderName)?.invalidateFiles();
      return;
    }
    for (const model of this.folders.values()) model.invalidateFiles();
  }

  invalidateTags(folderNames?: Iterable<string>): void {
    if (folderNames) {
      for (const folderName of folderNames) this.folders.get(folderName)?.invalidateTags();
      return;
    }
    for (const model of this.folders.values()) model.invalidateTags();
  }

  drop(folderName: string): void {
    for (const name of this.folders.keys()) {
      if (isFolderOrChild(name, folderName)) this.folders.delete(name);
    }
  }
}

export const folderLibraryModel = new FolderLibraryModel();
