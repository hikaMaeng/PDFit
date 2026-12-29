import { FREE_DRIVE_PATH, freeDriveBookPath } from '../../common/protocol/free-drive/index.js';
import { pageRevisionHeaders } from './pageRevision.js';

export interface ViewerStatePayload {
  page: number;
  scale: number;
  fitMode: 'none' | 'width' | 'height';
  viewMode: 'scroll' | 'single' | 'double';
  inverted: boolean;
  uiHidden: boolean;
  scrollTop: number;
  roboMinimized?: boolean;
}
export type ViewerStateReporter = (state: Omit<ViewerStatePayload, 'uiHidden'>, immediate?: boolean) => void | Promise<void>;

const savingViewerState = new Map<string, Promise<void>>();
const savingRobo = new Map<string, Promise<void>>();
const stateUrl = (folder: string, filename: string, driveFileId?: string | null, suffix = '') => {
  const path = `/api/viewer-state/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}${suffix}`;
  return driveFileId ? `${path}?driveFileId=${encodeURIComponent(driveFileId)}` : path;
};

async function readPosition<T>(url: string): Promise<T | null> {
  const pending = savingViewerState.get(url);
  if (pending) await pending.catch(() => {});
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Viewer state load failed: HTTP ${res.status}`);
  return (await res.json()) ?? null;
}

function savePosition(url: string, state: { page: number }, revision?: string | null) {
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

export function drivePosition(mountId: string, fileId: string) {
  const url = FREE_DRIVE_PATH + freeDriveBookPath(mountId, fileId) + '/position';
  return {
    read: () => readPosition<{ page: number }>(url),
    save: ({ page }: { page: number }) => savePosition(url, { page }),
  };
}

export const viewerStateApi = {
  get: async (folder: string, filename: string, driveFileId?: string | null): Promise<ViewerStatePayload | null> => {
    const pending = savingRobo.get(stateUrl(folder, filename, driveFileId, '/robo'));
    if (pending) await pending.catch(() => {});
    return readPosition<ViewerStatePayload>(stateUrl(folder, filename, driveFileId));
  },

  saveRobo: (folder: string, filename: string, minimized: boolean, driveFileId?: string | null) => {
    const url = stateUrl(folder, filename, driveFileId, '/robo');
    const write = async () => {
      const response = await fetch(url, {
        method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minimized }), signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Robo state save failed: HTTP ${response.status}`);
    };
    const previous = savingRobo.get(url);
    const saving = previous ? previous.then(write, write) : write();
    savingRobo.set(url, saving);
    return saving.finally(() => {
      if (savingRobo.get(url) === saving) savingRobo.delete(url);
    });
  },

  save: (folder: string, filename: string, state: ViewerStatePayload, driveFileId?: string | null, revision?: string | null) =>
    savePosition(stateUrl(folder, filename, driveFileId), state, revision),
};
