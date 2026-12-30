/**
 * Real-book covers (local libraries). The server stores the image; this module keeps
 * the version of every replaced cover so a card can put it in its thumbnail URL as `c`.
 * The rendered thumbnail is cached for good under its `v` URL, so a new URL is the only
 * way a browser that already holds the old cover shows the new one.
 *
 * State: `versions` is keyed by folder + NUL + filename, holds one short version per
 * replaced cover, lives for the page session, is bounded by the number of replaced
 * covers in the library, and is replaced wholesale by `loadCoverOverrides`.
 */
import { COVER_PREVIEW_KEY, THUMBNAIL_SIZE, type BookCoverSource, type LocalCoverSource } from '../../common/protocol/covers/index.js';
import { FREE_DRIVE_COVER_OVERRIDE_SUFFIX, FREE_DRIVE_PATH, freeDriveBookPath, type FreeDriveBookReference } from '../../common/protocol/free-drive/index.js';

export type { BookCoverSource };

export interface BookCoverCandidate {
  source: BookCoverSource;
  title: string;
  authors?: string;
  imageUrl: string;
  pageUrl: string;
  score: number;
}

interface CoverOverrideSummary { folder: string; filename: string; version: string; source: BookCoverSource | LocalCoverSource; title: string }

const key = (folder: string, filename: string) => `${folder}\u0000${filename}`;
let versions = new Map<string, string>();
const driveVersions = new Map<string, string>();
export const driveCoverIdentity = ({ mountId, fileId }: FreeDriveBookReference) => ({ folder: 'drive:' + mountId, filename: fileId });
/**
 * Local server thumbnails support cover editing unless the route is absent.
 * Loading the version list can take longer than opening the editor on an SMB library.
 */
let available: boolean | null = null;
let lastFailureAt = 0;
const RETRY_AFTER_FAILURE_MS = 5_000;
let revision = 0;
let loading: Promise<void> | null = null;
// Edits made while the current list request is in flight take precedence over its snapshot.
let pendingEdits: Map<string, string | null> | null = null;
const listeners = new Set<() => void>();
const notify = () => { revision += 1; for (const listener of listeners) listener(); };

export function subscribeCovers(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getCoversRevision(): number {
  return revision;
}

export function coversAvailable(): boolean {
  return available !== false;
}

export function coverVersion(folder: string, filename: string): string | undefined {
  return versions.get(key(folder, filename)) ?? driveVersions.get(key(folder, filename));
}

/**
 * A thumbnail only depends on its own cover version.
 * A card subscribes with this string, so a replaced cover re-renders that card only; the
 * global revision re-rendered every card in the library (715 cards took seconds).
 */
export function coverStateKey(folder: string, filename: string): string {
  return coverVersion(folder, filename) ?? '';
}

/** A new size must bypass previously immutable first pages and chosen covers. */
export function withCoverVersion(thumbnailUrl: string, folder: string, filename: string): string {
  const version = coverVersion(folder, filename);
  const sized = `${thumbnailUrl}${thumbnailUrl.includes('?') ? '&' : '?'}thumb=${THUMBNAIL_SIZE}`;
  return version ? `${sized}&c=${encodeURIComponent(version)}` : sized;
}

export function loadCoverOverrides(): Promise<void> {
  loading ??= (async () => {
    pendingEdits = new Map();
    try {
      const response = await fetch('/api/covers', { cache: 'no-cache' });
      if (response.status === 404 || response.status === 405) {
        if (available === null) { available = false; notify(); }
        return;
      }
      const payload = response.ok ? await response.json().catch(() => null) as { overrides?: CoverOverrideSummary[] } | null : null;
      if (!payload || !Array.isArray(payload.overrides)) {
        lastFailureAt = Date.now();
        return;
      }
      versions = new Map(payload.overrides.map((item) => [key(item.folder, item.filename), item.version]));
      for (const [identity, version] of pendingEdits) {
        if (version === null) versions.delete(identity);
        else versions.set(identity, version);
      }
      available = true;
      notify();
    } catch {
      // Offline, aborted, or refused by the browser: not an answer about the server.
      lastFailureAt = Date.now();
    } finally {
      pendingEdits = null;
      loading = null;
    }
  })();
  return loading;
}

export function refreshCoverOverrides(): Promise<void> {
  return loading ? loading.then(loadCoverOverrides) : loadCoverOverrides();
}

let refreshOnVisible = false;
/**
 * Loads the replaced-cover versions once per page and again whenever the tab becomes
 * visible, so a cover replaced in another tab or on another device shows up on return.
 */
export function ensureCoverOverrides(): void {
  if (!refreshOnVisible && typeof document !== 'undefined') {
    refreshOnVisible = true;
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && available !== false) void loadCoverOverrides(); });
  }
  if (available === null && !loading && Date.now() - lastFailureAt >= RETRY_AFTER_FAILURE_MS) void loadCoverOverrides();
}

async function errorText(response: Response): Promise<string> {
  const payload = await response.json().catch(() => null) as { error?: string } | null;
  return payload?.error ?? `HTTP ${response.status}`;
}

/** `source` limits the search to one site so the fast one can be shown without waiting for the slow one. */
export async function findCoverCandidates(query: string, signal?: AbortSignal, source?: BookCoverSource): Promise<{ candidates: BookCoverCandidate[]; failedSources: BookCoverSource[] }> {
  const response = await fetch(`/api/covers/candidates?q=${encodeURIComponent(query)}${source ? `&source=${encodeURIComponent(source)}` : ''}`, { signal });
  if (!response.ok) throw new Error(await errorText(response));
  return response.json() as Promise<{ candidates: BookCoverCandidate[]; failedSources: BookCoverSource[] }>;
}

/** Candidate image through the server, which accepts only the cover hosts. */
export function coverPreviewUrl(imageUrl: string): string {
  return `/api/covers/preview?url=${encodeURIComponent(imageUrl)}&thumb=${COVER_PREVIEW_KEY}`;
}

const overridePath = (driveBook?: FreeDriveBookReference) => driveBook
  ? FREE_DRIVE_PATH + freeDriveBookPath(driveBook.mountId, driveBook.fileId) + FREE_DRIVE_COVER_OVERRIDE_SUFFIX : '/api/covers';

export async function loadDriveCover(book: FreeDriveBookReference) {
  const target = driveCoverIdentity(book);
  const identity = key(target.folder, target.filename);
  const previous = driveVersions.get(identity);
  const result = await fetch(overridePath(book), { cache: 'no-store' });
  if (!result.ok) return;
  const { version } = await result.json() as { version: string | null };
  if (driveVersions.get(identity) !== previous) return;
  if (typeof version === 'string') driveVersions.set(identity, version);
  else driveVersions.delete(identity);
  notify();
}

export async function applyCover(folder: string, filename: string, candidate: BookCoverCandidate, driveBook?: FreeDriveBookReference): Promise<string> {
  const target = driveBook ? driveCoverIdentity(driveBook) : { folder, filename };
  const response = await fetch(overridePath(driveBook), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...target, imageUrl: candidate.imageUrl, source: candidate.source, title: candidate.title, pageUrl: candidate.pageUrl }),
  });
  return rememberAppliedCover(target.folder, target.filename, response, Boolean(driveBook));
}

export async function applyLocalCover(folder: string, filename: string, file: File, source: LocalCoverSource, title: string, driveBook?: FreeDriveBookReference): Promise<string> {
  const target = driveBook ? driveCoverIdentity(driveBook) : { folder, filename };
  const params = new URLSearchParams({ ...target, source, title: title.slice(0, 300) });
  const response = await fetch(`${overridePath(driveBook)}/image?${params}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  return rememberAppliedCover(target.folder, target.filename, response, Boolean(driveBook));
}

async function rememberAppliedCover(folder: string, filename: string, response: Response, drive: boolean): Promise<string> {
  if (!response.ok) throw new Error(await errorText(response));
  const record = await response.json() as CoverOverrideSummary;
  const identity = key(folder, filename);
  (drive ? driveVersions : versions).set(identity, record.version);
  if (!drive) pendingEdits?.set(identity, record.version);
  notify();
  return record.version;
}

export async function restoreCover(folder: string, filename: string, driveBook?: FreeDriveBookReference): Promise<void> {
  const target = driveBook ? driveCoverIdentity(driveBook) : { folder, filename };
  const response = await fetch(`${overridePath(driveBook)}?${new URLSearchParams(target)}`, { method: 'DELETE' });
  if (!response.ok) throw new Error(await errorText(response));
  const identity = key(target.folder, target.filename);
  (driveBook ? driveVersions : versions).delete(identity);
  if (!driveBook) pendingEdits?.set(identity, null);
  notify();
}

/** Search text for a PDF filename: extension, underscores and edition brackets removed. */
export function coverQueryFromFilename(filename: string): string {
  return filename
    .normalize('NFC')
    .replace(/\.pdf$/i, '')
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}
