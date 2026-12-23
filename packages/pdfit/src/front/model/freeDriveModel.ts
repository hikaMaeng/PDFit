
import {
  FREE_DRIVE_PATH, freeDriveBookPath, freeDriveMountedFolders, parseDriveBookDetails, parseDriveFolderPage, parseDrivePairing, parseDriveState, uuidPattern,
  type DriveBookChange, type DriveEntry, type DriveFolderPage, type DriveLibraryState,
} from '../../common/protocol/free-drive/index.js';
import { accountScopedName } from './browserAccount.js';
import { publishTagChange } from './tagDetailsEvents.js';

const pendingKey = () => accountScopedName('pdfit.free-drive.pending');
export const driveEntryKey = (entry: DriveEntry, mountId: string) => freeDriveBookPath(entry.mountId ?? mountId, entry.id);
export const freeDriveFolderHref = (mountId: string, folderId?: string | null) => '/drive/' + encodeURIComponent(mountId)
  + (folderId ? '?' + new URLSearchParams({ folder: folderId }) : '');
const listeners = () => {
  const handlers = new Set<() => void>();
  let version = 0;
  return {
    subscribe(fn: () => void) { handlers.add(fn); return () => { handlers.delete(fn); }; },
    version: () => version,
    changed() { version += 1; handlers.forEach((fn) => fn()); },
  };
};

async function request(path: string, init?: RequestInit) {
  const response = await fetch(FREE_DRIVE_PATH + path, { cache: 'no-store', ...init });
  if (!response.ok) throw response.status;
  return response;
}

export async function changeFreeDriveBook(mountId: string, fileId: string, change: DriveBookChange) {
  const response = await request(freeDriveBookPath(mountId, fileId), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
  });
  const details = parseDriveBookDetails(await response.json());
  if ('tag' in change) {
    window.dispatchEvent(new Event('tags-changed'));
    publishTagChange();
  }
  return details;
}

class DriveLibraryModel {
  readonly events = listeners();
  state: DriveLibraryState | null = null;
  authorizationUrl = '';
  busy = false;
  waiting = false;
  error: number | null = null;
  private loading: Promise<void> | null = null;
  private pairingId = '';
  private cancelled = false;
  private started = false;

  load() {
    if (!this.loading) {
      this.loading = request('').then(async (response) => {
        this.state = parseDriveState(await response.json());
      }).catch((error: unknown) => {
        this.error = typeof error === 'number' ? error : 503;
      }).finally(() => {
        this.loading = null;
        this.events.changed();
      });
    }
    return this.loading;
  }

  async reload() {
    await this.loading;
    return this.load();
  }

  initialize() {
    if (this.started) return;
    this.started = true;
    void this.load();
    try {
      const saved = JSON.parse(sessionStorage.getItem(pendingKey()) ?? 'null') as { id?: string; expiresAt?: number } | null;
      if (saved?.id && uuidPattern.test(saved.id) && typeof saved.expiresAt === 'number' && saved.expiresAt > Date.now()) {
        this.pairingId = saved.id;
        this.waiting = true;
        this.events.changed();
        void this.poll(saved.id, saved.expiresAt);
      } else {
        sessionStorage.removeItem(pendingKey());
      }
    } catch { /* The session still works when browser storage is disabled. */ }
  }

  private async action(work: () => Promise<void>) {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    this.events.changed();
    try { await work(); }
    catch (error) { this.error = typeof error === 'number' ? error : 503; }
    finally { this.busy = false; this.events.changed(); }
  }

  connect(go: (url: string) => void) {
    this.cancelled = false;
    return this.action(async () => {
      const pairing = parseDrivePairing(await (await request('/pairings', { method: 'POST' })).json());
      const expiresAt = Date.now() + 600_000;
      this.pairingId = pairing.id;
      this.authorizationUrl = pairing.authorizationUrl;
      this.waiting = true;
      try { sessionStorage.setItem(pendingKey(), JSON.stringify({ id: pairing.id, expiresAt })); } catch {}
      go(pairing.authorizationUrl);
      void this.poll(pairing.id, expiresAt);
    });
  }

  cancel() {
    const id = this.pairingId;
    this.clearPairing();
    return this.action(async () => {
      if (id) await request('/pairings/' + id, { method: 'DELETE' });
      await this.reload();
    });
  }

  private clearPairing() {
    this.cancelled = true;
    this.waiting = false;
    this.pairingId = '';
    this.authorizationUrl = '';
    try { sessionStorage.removeItem(pendingKey()); } catch {}
    this.events.changed();
  }

  private async poll(id: string, expiresAt: number) {
    if (this.cancelled || id !== this.pairingId) return;
    try {
      if (Date.now() >= expiresAt) throw 404;
      const response = await request('/pairings/' + id + '/claim', { method: 'POST' });
      if (id !== this.pairingId) return;
      if (response.status === 202) {
        setTimeout(() => void this.poll(id, expiresAt), 2500);
        return;
      }
      this.clearPairing();
      await this.reload();
    } catch (error) {
      if (id !== this.pairingId) return;
      // A brief loss of connectivity must not discard an approved pairing.
      if ((typeof error !== 'number' || error >= 500) && Date.now() < expiresAt) {
        setTimeout(() => void this.poll(id, expiresAt), 4000);
        return;
      }
      this.error = 410;
      this.clearPairing();
    }
  }

  attach(accountId: string, folder: string, complete?: () => void) {
    return this.action(async () => {
      await request('/mounts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId, folder }),
      });
      await this.reload();
      complete?.();
    });
  }

  remove(kind: 'accounts' | 'mounts', id: string) {
    return this.action(async () => {
      await request('/' + kind + '/' + id, { method: 'DELETE' });
      clearFolderModels(kind, id);
      await this.reload();
    });
  }
}

class DriveFolderModel {
  readonly events = listeners();
  page: DriveFolderPage | null = null;
  loading = false;
  error: number | null = null;
  readonly pendingBooks = new Set<string>();

  constructor(readonly path: string) {}

  async load(append = false, method: string = freeDriveMountedFolders.method) {
    if (this.loading || this.pendingBooks.size || (append && !this.page?.nextPageToken)) return;
    this.loading = true;
    this.error = null;
    this.events.changed();
    try {
      const url = new URL(this.path, 'https://pdfit.invalid');
      if (append && this.page?.nextPageToken) url.searchParams.set('pageToken', this.page.nextPageToken);
      const page = parseDriveFolderPage(await (await request(url.pathname + url.search, { method })).json());
      if (append && this.page) page.entries.unshift(...this.page.entries);
      this.page = page;
      if (page.catalogChanged) void freeDriveLibrary.reload();
    } catch (error) {
      this.error = typeof error === 'number' ? error : 503;
      if (this.error === 404) {
        this.page = null;
        if (this.path.startsWith('/mounts/')) void freeDriveLibrary.reload();
      }
    } finally {
      this.loading = false;
      this.events.changed();
    }
  }

  sync() {
    return this.load(false, freeDriveMountedFolders.syncMethod);
  }

  async changeBook(mountId: string, fileId: string, change: DriveBookChange) {
    const path = freeDriveBookPath(mountId, fileId);
    if (this.loading || this.pendingBooks.has(path)) return false;
    this.pendingBooks.add(path);
    this.events.changed();
    try {
      const details = await changeFreeDriveBook(mountId, fileId, change);
      if (this.page) {
        const entries = this.page.entries.map((entry) => driveEntryKey(entry, mountId) === path ? { ...entry, details } : entry);
        this.page = { ...this.page, entries: entries.filter((entry) => !(
          driveEntryKey(entry, mountId) === path &&
          ((this.path === '/books?collection=favorites' && !details.favorite) ||
            (this.path === '/books?collection=tags' && !details.tags.length))
        )) };
      }
      return true;
    } catch {
      return false;
    } finally {
      this.pendingBooks.delete(path);
      this.events.changed();
    }
  }
}

const folderModels = new Map<string, DriveFolderModel>();
export const freeDriveLibrary = new DriveLibraryModel();

function clearFolderModels(kind: 'accounts' | 'mounts', id: string) {
  for (const path of folderModels.keys()) {
    // Removing an account can detach several mounts at once.
    if (kind === 'accounts' || path.startsWith('/mounts/' + id + '/')) folderModels.delete(path);
  }
}

export function freeDriveFolderModel(path: string) {
  const existing = folderModels.get(path);
  if (existing) return existing;
  if (folderModels.size >= 64) folderModels.delete(folderModels.keys().next().value!);
  const model = new DriveFolderModel(path);
  folderModels.set(path, model);
  return model;
}
