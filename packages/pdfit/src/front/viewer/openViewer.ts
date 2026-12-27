// see docs/internals.md#reused-viewer-window-contract
import { accountScopedName, accountScopedResourceUrl } from '../model/browserAccount.js';
import { localPdfUrl } from './localPdfUrl.js';

export const VIEWER_REOPENED = 'pdfit-viewer-reopened';

export interface OpenViewerRequest {
  folder: string;
  filename: string;
  page?: number | null;
  driveFileId?: string | null;
  sample?: boolean;
}

interface ViewerWindowRecord {
  target: string;
  ownerId: string;
}

interface ViewerCommand extends OpenViewerRequest {
  type: 'pdfit-viewer-command';
  requestId: string;
}

const REGISTRY_KEY = 'pdfit.open-viewers.v2';
const TARGET_PREFIX = 'pdfit-viewer-';
const REUSE_ACK_TIMEOUT_MS = 180;
const PENDING_UPLOAD_PREFIX = 'pending-upload-';

export function isPendingUploadDriveFileId(driveFileId: string | null | undefined): boolean {
  return driveFileId?.startsWith(PENDING_UPLOAD_PREFIX) ?? false;
}

export function viewerDocumentKey(folder: string, filename: string, driveFileId?: string | null, sample = false) {
  return JSON.stringify([folder, filename, driveFileId ?? null, sample]);
}

function readRegistry(): Record<string, ViewerWindowRecord> {
  try {
    const value = window.localStorage.getItem(accountScopedName(REGISTRY_KEY));
    return value ? JSON.parse(value) as Record<string, ViewerWindowRecord> : {};
  } catch {
    return {};
  }
}

function writeRegistry(registry: Record<string, ViewerWindowRecord>) {
  try {
    window.localStorage.setItem(accountScopedName(REGISTRY_KEY), JSON.stringify(registry));
  } catch {
    // Opening a viewer still works when browser storage is unavailable.
  }
}

function randomId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function viewerWindowName(folder: string, filename: string, driveFileId?: string | null, sample?: boolean) {
  const scoped = accountScopedName(TARGET_PREFIX);
  // ':' never appears in an encoded account id or key, so the two parts cannot run together.
  const prefix = scoped === TARGET_PREFIX ? TARGET_PREFIX : `${scoped}:`;
  return `${prefix}${encodeURIComponent(viewerDocumentKey(folder, filename, driveFileId, sample))}`;
}

export function viewerUrl({ folder, filename, page, driveFileId, sample }: OpenViewerRequest) {
  const path = `/viewer/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}`;
  const query = new URLSearchParams();
  if (page && page > 0) query.set('page', String(page));
  if (driveFileId) query.set('driveFileId', driveFileId);
  if (sample) query.set('sample', '1');
  const search = query.toString();
  return accountScopedResourceUrl(search ? `${path}?${search}` : path);
}

export function registerViewerWindow(folder: string, filename: string, driveFileId?: string | null, sample?: boolean) {
  const key = viewerDocumentKey(folder, filename, driveFileId, sample);
  const ownerId = randomId();
  const target = viewerWindowName(folder, filename, driveFileId, sample);
  const registry = readRegistry();
  registry[key] = { target, ownerId };
  writeRegistry(registry);

  return () => {
    const current = readRegistry();
    if (current[key]?.ownerId !== ownerId) return;
    delete current[key];
    writeRegistry(current);
  };
}

export function isViewerCommand(value: unknown): value is ViewerCommand {
  if (!value || typeof value !== 'object') return false;
  const command = value as Partial<ViewerCommand>;
  return command.type === 'pdfit-viewer-command'
    && typeof command.requestId === 'string'
    && typeof command.folder === 'string'
    && typeof command.filename === 'string'
    && (command.driveFileId == null || typeof command.driveFileId === 'string')
    && (command.sample == null || typeof command.sample === 'boolean')
    && (command.page == null || (Number.isSafeInteger(command.page) && command.page > 0));
}

/**
 * Focuses the active same-book viewer and sends it a navigation command. A
 * missing acknowledgement means the registry was stale, so the blank target is
 * immediately navigated as a new viewer instead.
 */
export function openViewer(request: OpenViewerRequest) {
  if (isPendingUploadDriveFileId(request.driveFileId)) return false;
  const { folder, filename, driveFileId, sample } = request;
  const target = viewerWindowName(folder, filename, driveFileId, sample);
  const url = viewerUrl(request);
  const record = readRegistry()[viewerDocumentKey(folder, filename, driveFileId, sample)];

  // Let Windows start its network-file scan during viewer startup. No document
  // bytes or revisions cross windows. A failed hint must never block navigation.
  const prepare = () => {
    if (driveFileId || sample || !/\.pdf$/i.test(filename)) return;
    void fetch(accountScopedResourceUrl(localPdfUrl(folder, filename)), {
      method: 'HEAD', cache: 'no-store', headers: { 'X-Pdfit-Open': '1' },
    }).catch(() => undefined);
  };
  const launch = () => {
    const opened = window.open(url, target);
    if (opened) prepare();
    opened?.focus();
    return Boolean(opened);
  };
  if (!record || record.target !== target) return launch();

  // An empty URL reuses a named browsing context without replacing its current
  // document. It creates a blank target only when a stale registry remains.
  const existing = window.open('', target);
  if (!existing || existing.closed) return launch();

  const requestId = randomId();
  let acknowledged = false;
  const acknowledge = (event: MessageEvent) => {
    const data = event.data as { type?: string; requestId?: string } | null;
    if (event.origin !== window.location.origin || data?.type !== 'pdfit-viewer-command-ack' || data.requestId !== requestId) return;
    acknowledged = true;
    window.removeEventListener('message', acknowledge);
  };
  window.addEventListener('message', acknowledge);
  window.setTimeout(() => {
    window.removeEventListener('message', acknowledge);
    if (!acknowledged && !existing.closed) {
      existing.location.replace(url);
      prepare();
    }
  }, REUSE_ACK_TIMEOUT_MS);

  existing.postMessage({ type: 'pdfit-viewer-command', requestId, ...request } satisfies ViewerCommand, window.location.origin);
  existing.focus();
  return true;
}
