
import {
  FREE_DRIVE_PATH, freeDriveBookPath, freeDriveMountedFolders, parseDriveBookDetails, parseDriveFolderPage, parseDrivePairing, parseDriveState, uuidPattern,
  type DriveBookChange, type DriveEntry, type DriveFolderPage, type DriveLibraryState, type DriveMount,
} from '../../common/protocol/free-drive/index.js';
import { sameSnapshot } from './sameSnapshot.js';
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

function stableRows<T extends { id: string }>(before: T[] | undefined, next: T[]): T[] {
  if (!before) return next;
  const previous = new Map(before.map(row => [row.id, row]));
  const rows = next.map(row => {
    const old = previous.get(row.id);
    return old && sameSnapshot(old, row) ? old : row;
  });
  return rows.length === before.length && rows.every((row, i) => row === before[i]) ? before : rows;
}

const emptyMounts: readonly DriveMount[] = [];

class DriveLibraryModel {
  private readonly byAccount = new Map<string, DriveMount[]>();
  mountsFor(accountId: string): readonly DriveMount[] {
    return this.byAccount.get(accountId) ?? emptyMounts;
  }

  private updateState(next: DriveLibraryState) {
    const accounts = stableRows(this.state?.accounts, next.accounts);
    const mounts = stableRows(this.state?.mounts, next.mounts);
    if (accounts === this.state?.accounts && mounts === this.state.mounts) return;
    const groups = new Map<string, DriveMount[]>();
    for (const mount of mounts) {
      const group = groups.get(mount.accountId);
      if (group) group.push(mount);
      else groups.set(mount.accountId, [mount]);
    }
    for (const id of this.byAccount.keys()) if (!groups.has(id)) this.byAccount.delete(id);
    for (const [id, rows] of groups) this.byAccount.set(id, stableRows(this.byAccount.get(id), rows));
    this.state = { accounts, mounts };
  }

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
      let changed = false;
      this.loading = request('').then(async (response) => {
        const previous = this.state;
        this.updateState(parseDriveState(await response.json()));
        changed = previous !== this.state || this.error !== null;
        this.error = null;
      }).catch((error: unknown) => {
        const status = typeof error === 'number' ? error : 503;
        changed = this.error !== status;
        this.error = status;
      }).finally(() => {
        this.loading = null;
        if (changed) this.events.changed();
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
      if (this.page) {
        const before = new Map(this.page.entries.map(entry => [driveEntryKey(entry, ''), entry]));
        page.entries = page.entries.map(entry => {
          const old = before.get(driveEntryKey(entry, ''));
          return old && sameSnapshot(old, entry) ? old : entry;
        });
      }
      if (!sameSnapshot(this.page, page)) this.page = page;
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
