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

const pendingViewerState = new Map<string, ReturnType<typeof setTimeout>>();
const savingViewerState = new Map<string, Promise<void>>();
const savingRobo = new Map<string, Promise<void>>();
const stateUrl = (folder: string, filename: string, driveFileId?: string | null, suffix = '') => {
  const path = `/api/viewer-state/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}${suffix}`;
  return driveFileId ? `${path}?driveFileId=${encodeURIComponent(driveFileId)}` : path;
};

export const viewerStateApi = {
  get: async (folder: string, filename: string, driveFileId?: string | null): Promise<ViewerStatePayload | null> => {
    const pending = savingRobo.get(stateUrl(folder, filename, driveFileId, '/robo'));
    if (pending) await pending.catch(() => {});
    const res = await fetch(stateUrl(folder, filename, driveFileId), { cache: 'no-store' });
    if (!res.ok) throw new Error(`Viewer state load failed: HTTP ${res.status}`);
    const data = await res.json();
    return data ?? null;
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

  save: (folder: string, filename: string, state: ViewerStatePayload, driveFileId?: string | null, immediate = false, revision?: string | null): void | Promise<void> => {
    const key = driveFileId ?? `${folder}\0${filename}`;
    const pending = pendingViewerState.get(key);
    if (pending) clearTimeout(pending);
    pendingViewerState.delete(key);

    const send = () => {
      const write = async () => {
        const response = await fetch(stateUrl(folder, filename, driveFileId), {
          keepalive: immediate,
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...pageRevisionHeaders(revision) },
          body: JSON.stringify(state),
        });
        if (!response.ok) throw new Error(`Viewer state save failed: HTTP ${response.status}`);
      };
      const previous = savingViewerState.get(key);
      const saving = previous ? previous.catch(() => {}).then(write) : write();
      savingViewerState.set(key, saving);
      return saving.finally(() => {
        if (savingViewerState.get(key) === saving) savingViewerState.delete(key);
      });
    };
    if (immediate) return send();
    pendingViewerState.set(key, setTimeout(() => {
      pendingViewerState.delete(key);
      void send().catch(() => {});
    }, 750));
  },
};
