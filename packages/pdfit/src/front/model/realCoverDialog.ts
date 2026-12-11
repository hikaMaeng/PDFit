import { MAX_COVER_IMAGE_BYTES, MAX_LOCAL_COVER_PIXELS, sniffCoverImageType, type LocalCoverSource } from '../../common/protocol/covers/index.js';
import { applyCover, applyLocalCover, coverQueryFromFilename, findCoverCandidates, restoreCover, type BookCoverCandidate, type BookCoverSource } from '../api/covers.js';
import type { FreeDriveBookReference } from '../../common/protocol/free-drive/index.js';

export interface LocalCoverCandidate {
  source: LocalCoverSource;
  file: File;
  preview: string;
  number: number;
}

const searchSources: BookCoverSource[] = ['YES24', 'Open Library'];

export class RealCoverDialogModel {
  readonly found: BookCoverCandidate[] = [];
  readonly local: LocalCoverCandidate[] = [];
  readonly failedSources = new Set<BookCoverSource>();
  searching = false;
  searched = false;
  applying = false;
  error: string | null = null;
  invalidImage = false;

  private disposed = false;
  private searchController: AbortController | null = null;
  private readonly previews = new Set<string>();
  private nextImageNumber = 0;
  private version = 0;
  private readonly listeners = new Set<() => void>();

  constructor(readonly folder: string, readonly filename: string, readonly driveBook?: FreeDriveBookReference) {}

  getVersion = () => this.version;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private emit() {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  private cancelSearch() {
    this.searchController?.abort();
    this.searchController = null;
    this.searching = false;
  }

  async search(text: string) {
    const query = text.trim();
    if (!query || this.disposed || this.applying) return;
    this.cancelSearch();
    const controller = new AbortController();
    this.searchController = controller;
    this.searching = true;
    this.searched = false;
    this.error = null;
    this.found.length = 0;
    this.failedSources.clear();
    this.emit();

    let failure: string | null = null;
    let succeeded = false;
    await Promise.all(searchSources.map(async (source) => {
      try {
        const result = await findCoverCandidates(query, controller.signal, source);
        if (controller.signal.aborted) return;
        succeeded = true;
        this.found.push(...result.candidates);
        this.found.sort((left, right) => right.score - left.score);
        for (const failed of result.failedSources) this.failedSources.add(failed);
      } catch (reason) {
        if (controller.signal.aborted) return;
        failure = reason instanceof Error ? reason.message : String(reason);
        this.failedSources.add(source);
      }
      this.emit();
    }));
    if (controller.signal.aborted) return;
    this.cancelSearch();
    this.searched = true;
    if (!succeeded) this.error = failure;
    this.emit();
  }

  async addImages(files: File[], source: LocalCoverSource) {
    if (this.disposed || this.applying) return;
    this.invalidImage = false;
    this.emit();
    for (const file of files) {
      const candidate = await this.previewImage(file, source);
      if (this.disposed) return;
      if (candidate) this.local.push(candidate);
      else this.invalidImage = true;
      this.emit();
    }
  }

  private async previewImage(file: File, source: LocalCoverSource): Promise<LocalCoverCandidate | null> {
    if (!file.size || file.size > MAX_COVER_IMAGE_BYTES) return null;
    const number = ++this.nextImageNumber;
    const header = await file.slice(0, 12).arrayBuffer().catch(() => null);
    const type = header && sniffCoverImageType(new Uint8Array(header));
    if (this.disposed || !type) return null;
    const preview = URL.createObjectURL(file.slice(0, file.size, type));
    this.previews.add(preview);
    try {
      const image = new Image();
      image.src = preview;
      await image.decode();
      if (image.naturalWidth * image.naturalHeight <= MAX_LOCAL_COVER_PIXELS) return { source, file, preview, number };
    } catch {
      // An unreadable image has no selectable preview.
    }
    if (this.previews.delete(preview)) URL.revokeObjectURL(preview);
    return null;
  }

  choose(candidate: BookCoverCandidate | LocalCoverCandidate, title: string) {
    return this.apply(() => 'file' in candidate
      ? applyLocalCover(this.folder, this.filename, candidate.file, candidate.source, title, this.driveBook)
      : applyCover(this.folder, this.filename, candidate, this.driveBook));
  }

  restore() {
    return this.apply(() => restoreCover(this.folder, this.filename, this.driveBook));
  }

  private async apply(save: () => Promise<unknown>): Promise<boolean> {
    if (this.disposed || this.applying) return false;
    this.cancelSearch();
    this.applying = true;
    this.error = null;
    this.emit();
    try {
      await save();
      return !this.disposed;
    } catch (reason) {
      if (this.disposed) return false;
      this.error = reason instanceof Error ? reason.message : String(reason);
      this.applying = false;
      this.emit();
      return false;
    }
  }

  dispose() {
    this.disposed = true;
    this.cancelSearch();
    for (const preview of this.previews) URL.revokeObjectURL(preview);
    this.previews.clear();
    this.local.length = 0;
  }
}

const sessions = new Map<string, RealCoverDialogModel>();

export function getRealCoverDialog(id: string) {
  return sessions.get(id);
}

export function openRealCoverDialog(id: string, folder: string, filename: string, driveBook?: FreeDriveBookReference) {
  closeRealCoverDialog(id);
  const model = new RealCoverDialogModel(folder, filename, driveBook);
  sessions.set(id, model);
  void model.search(coverQueryFromFilename(filename));
}

export function closeRealCoverDialog(id: string) {
  sessions.get(id)?.dispose();
  sessions.delete(id);
}
