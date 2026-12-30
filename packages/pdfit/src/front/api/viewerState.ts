import { FREE_DRIVE_PATH, freeDriveBookPath } from '../../common/protocol/free-drive/index.js';
import { pageRevisionHeaders } from './pageRevision.js';

export interface ViewerStatePayload {
  page: number;
  scale: number;
  fitMode: 'none' | 'width' | 'height';
  viewMode: 'scroll' | 'single' | 'double';
  inverted: boolean;
  scrollTop: number;
  roboMinimized?: boolean;
  showIndicators?: boolean;
}
export type ViewerStateReporter = (state: ViewerStatePayload, immediate?: boolean) => void | Promise<void>;

const savingViewerState = new Map<string, Promise<void>>();
const stateUrl = (folder: string, filename: string, driveFileId?: string | null, suffix = '') => {
  const path = `/api/viewer-state/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}${suffix}`;
  return driveFileId ? `${path}?driveFileId=${encodeURIComponent(driveFileId)}` : path;
};

async function readPosition<T>(url: string, ...preferences: string[]): Promise<T | null> {
  const pending = [url, ...preferences].map(key => savingViewerState.get(key)).filter(Boolean);
  if (pending.length) await Promise.allSettled(pending);
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Viewer state load failed: HTTP ${res.status}`);
  return (await res.json()) ?? null;
}

function saveState(url: string, state: { page: number } | { visible: boolean } | { minimized: boolean }, revision?: string | null) {
  const write = async () => {
    const response = await fetch(url, {
      method: 'PUT', keepalive: true, signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/json', ...pageRevisionHeaders(revision) },
      body: JSON.stringify(state),
    });
    if (!response.ok) throw new Error(`Viewer state save failed: HTTP ${response.status}`);
  };
  const previous = savingViewerState.get(url);
  const saving = previous ? previous.then(write, write) : write();
  savingViewerState.set(url, saving);
  return saving.finally(() => {
    if (savingViewerState.get(url) === saving) savingViewerState.delete(url);
  });
}

type DrivePosition = Pick<ViewerStatePayload, 'page' | 'showIndicators'>;

export function drivePosition(mountId: string, fileId: string) {
  const book = FREE_DRIVE_PATH + freeDriveBookPath(mountId, fileId);
  return {
    read: () => readPosition<DrivePosition>(book + '/position', book + '/indicators'),
    save: ({ page }: DrivePosition) => saveState(book + '/position', { page }),
    saveIndicators: (visible: boolean) => saveState(book + '/indicators', { visible }),
  };
}

export const viewerStateApi = {
  get: (folder: string, filename: string, driveFileId?: string | null) =>
    readPosition<ViewerStatePayload>(stateUrl(folder, filename, driveFileId),
      stateUrl(folder, filename, driveFileId, '/robo'), stateUrl(folder, filename, driveFileId, '/indicators')),

  saveIndicators: (folder: string, filename: string, visible: boolean, driveFileId?: string | null) =>
    saveState(stateUrl(folder, filename, driveFileId, '/indicators'), { visible }),

  saveRobo: (folder: string, filename: string, minimized: boolean, driveFileId?: string | null) =>
    saveState(stateUrl(folder, filename, driveFileId, '/robo'), { minimized }),

  save: (folder: string, filename: string, state: ViewerStatePayload, driveFileId?: string | null, revision?: string | null) =>
    saveState(stateUrl(folder, filename, driveFileId), state, revision),
};
