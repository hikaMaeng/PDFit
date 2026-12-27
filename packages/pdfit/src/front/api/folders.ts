import { uiText } from '../i18n/uiText.js';
import { pdfitMessage } from '../i18n/messages.js';
import { normalizeNewFolderName, type CreateLibraryFolderRequest, type FolderInfo } from '../../common/protocol/library-folder/index.js';
import { accountScopedResourceUrl } from '../model/browserAccount.js';
import { localPdfUrl } from '../viewer/localPdfUrl.js';
import { pdfitLanguagePreferenceModel } from '../model/languagePreference.js';
import type { RecentBookRecord } from '../../shared/index.js';
export type { FolderInfo } from '../../common/protocol/library-folder/index.js';

export interface PdfInfo extends Partial<import('../../common/protocol/bookmarks/index.js').BookClipCount> {
  name: string;
  size: number;
  modifiedAt: string;
  uploadedAt?: string;
  driveFileId?: string;
}

import { isPdfFile } from '../upload/pdfFile.js';
import { backgroundSyncModel } from '../model/backgroundSyncModel.js';
import { publishLibraryFileMutation } from '../model/libraryMutationEvents.js';
import { beginMutationPerformance } from '../model/mutationPerformance.js';
import { FILE_RENAME_PATH, parseRenamedPdf, type RenamePdfRequest } from '../../common/protocol/file-rename/index.js';
import { renameOpenedDocument } from '../model/documentOpenHistory.js';

export class FileRenameError extends Error {
  constructor(readonly status: number) { super('PDF rename failed.'); }
}

async function renameFile(input: RenamePdfRequest): Promise<void> {
  const response = await fetch(`/api/folders${FILE_RENAME_PATH}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  if (!response.ok) throw new FileRenameError(response.status);
  const file = parseRenamedPdf(await response.json());
  if (!file || file.name !== input.newName) throw new FileRenameError(500);
  renameOpenedDocument(input.folder, input.filename, file.name);
  publishLibraryFileMutation({ kind: 'rename', folder: input.folder, filename: input.filename, file });
  notifyFoldersChanged();
  window.dispatchEvent(new Event('book-renamed'));
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch('/api' + url, options);
  if (res.status === 204) return undefined as T;
  let data: { error?: string; code?: string } & T;
  try { data = await res.json() as { error?: string; code?: string } & T; }
  catch { throw new Error(responseError(res.status)); }
  if (!res.ok && data.code === 'LIBRARY_OFFLINE') throw new Error(uiText("저장소가 응답하지 않습니다. 잠시 후 다시 시도해 주세요."));
  if (!res.ok) throw new Error(res.status === 429 ? responseError(429) : data.error ?? responseError(res.status));
  return data as T;
}

function responseError(status: number): string {
  if (status === 429) return uiText("요청이 많아 잠시 지연되고 있습니다. 잠시 후 다시 시도해 주세요.");
  return uiText("요청을 처리하지 못했습니다 (HTTP {p0}).", { p0: status });
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function notifyFoldersChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('folders-changed'));
}

function runInBackground(label: string, action: () => Promise<void>, retry: () => void): void {
  const syncId = backgroundSyncModel.begin(label, retry);
  backgroundSyncModel.syncing(syncId);
  void action().then(() => backgroundSyncModel.complete(syncId)).catch((error) => {
    backgroundSyncModel.fail(syncId, errorMessage(error, `${label} failed.`), retry);
  });
}

function uploadPdfs(folder: string, files: File[], onProgress?: (pct: number) => void, onPhase?: (phase: 'uploading' | 'indexing' | 'refreshing') => void) {
  return new Promise<PdfInfo[]>((resolve, reject) => {
    const form = new FormData();
    files.forEach((f) => form.append('files', f));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/folders/${encodeURIComponent(folder)}/files`);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 70)); };
    xhr.onload = () => {
      let data: { error?: string } & PdfInfo[];
      try { data = JSON.parse(xhr.responseText) as typeof data; } catch { reject(new Error(uiText("업로드 실패 (HTTP {p0})", { p0: xhr.status }))); return; }
      if (xhr.status >= 400) reject(new Error(data.error ?? uiText("업로드 실패")));
      else { onPhase?.('indexing'); onProgress?.(85); resolve(data as PdfInfo[]); }
    };
    xhr.onerror = () => reject(new Error(uiText("네트워크 오류")));
    xhr.send(form);
  });
}

function retryMutation(action: () => Promise<unknown>): void {
  void action().catch(() => undefined);
}

async function createFolder(input: string, parent?: string): Promise<FolderInfo> {
  const name = normalizeNewFolderName(input);
  if (!name) throw new Error(pdfitMessage(pdfitLanguagePreferenceModel.language, 'folderNameInvalid'));
  return request<FolderInfo>('/folders', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, parent } satisfies CreateLibraryFolderRequest),
  });
}

async function renameFolder(name: string, newName: string): Promise<FolderInfo> {
  const saved = await request<FolderInfo>(`/folders/${encodeURIComponent(name)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ newName }),
  });
  notifyFoldersChanged();
  return saved;
}

function deleteFolder(name: string) {
  return request<{ ok: boolean }>('/folders/' + encodeURIComponent(name), { method: 'DELETE' });
}

async function updateFolderColorOptimistically(name: string, color: string): Promise<{ ok: boolean }> {
  const timing = beginMutationPerformance('folder.color');
  notifyFoldersChanged(); timing.mark('ui');
  const retry = () => retryMutation(() => updateFolderColorOptimistically(name, color));
  runInBackground('Saving folder color', async () => {
    timing.mark('request-start');
    try {
      await request<{ ok: boolean }>(`/folders/${encodeURIComponent(name)}/color`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ color }) });
      timing.mark('server-response'); timing.mark('sync-complete');
    } catch (error) {
      notifyFoldersChanged(); timing.mark('failed'); throw error;
    }
  }, retry);
  return { ok: true };
}

function deleteFile(folder: string, filename: string, driveFileId?: string) {
  return request<{ ok: boolean } & PdfInfo>('/folders/' + encodeURIComponent(folder) + '/files/' + encodeURIComponent(filename), {
    method: 'DELETE',
    headers: driveFileId ? { 'Content-Type': 'application/json' } : undefined,
    body: driveFileId ? JSON.stringify({ driveFileId }) : undefined,
  });
}

function moveFile(fromFolder: string, toFolder: string, filename: string, driveFileId?: string) {
  return request<{ ok: boolean } & PdfInfo>('/folders/move', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fromFolder, toFolder, filename, driveFileId }),
  });
}

const pendingUploads = new Map<string, PdfInfo>();

async function uploadFilesOptimistically(folder: string, files: File[], onProgress?: (pct: number) => void, onPhase?: (phase: 'uploading' | 'indexing' | 'refreshing') => void, retryOperationIds?: Map<string, string>): Promise<PdfInfo[]> {
  if (!(await Promise.all(files.map(isPdfFile))).every(Boolean)) throw new Error(uiText("유효한 PDF 파일만 업로드할 수 있습니다."));
  const timestamp = new Date().toISOString();
  const operations = files.map((file) => {
    const key = `${folder}\0${file.name}`;
    const existing = pendingUploads.get(key);
    if (existing) return { key, file, operationId: '', placeholder: existing, duplicate: true };
    const operationId = retryOperationIds?.get(key) ?? crypto.randomUUID();
    const placeholder: PdfInfo = { name: file.name, size: file.size, modifiedAt: timestamp, uploadedAt: timestamp, driveFileId: `pending-upload-${operationId}` };
    pendingUploads.set(key, placeholder);
    return { key, file, operationId, placeholder, duplicate: false };
  });
  const created = operations.filter((operation) => !operation.duplicate);
  for (const operation of created) publishLibraryFileMutation({ kind: 'upsert', folder, file: operation.placeholder });
  notifyFoldersChanged();
  const progress = new Map(created.map((operation) => [operation.key, 0]));
  const updateProgress = () => onProgress?.(Math.round([...progress.values()].reduce((sum, value) => sum + value, 0) / Math.max(1, progress.size)));
  let nextIndex = 0;
  const uploadOne = async (operation: typeof created[number]) => {
    const timing = beginMutationPerformance('file.upload', operation.operationId);
    timing.mark('ui');
    const retry = () => retryMutation(() => uploadFilesOptimistically(folder, [operation.file], onProgress, onPhase, new Map([[operation.key, operation.operationId]])));
    const syncId = backgroundSyncModel.begin(`Uploading ${operation.file.name}`, retry);
    backgroundSyncModel.syncing(syncId); timing.mark('request-start');
    try {
      const result = await uploadPdfs(folder, [operation.file], (value) => { progress.set(operation.key, value); updateProgress(); }, (phase) => {
        onPhase?.(phase);
        backgroundSyncModel.setLabel(syncId, phase === 'uploading' ? `Uploading ${operation.file.name}` : `Saving ${operation.file.name}`);
      });
      const saved = result[0];
      timing.mark('server-response');
      publishLibraryFileMutation({ kind: 'remove', folder, filename: operation.file.name, driveFileId: operation.placeholder.driveFileId });
      if (saved) publishLibraryFileMutation({ kind: 'upsert', folder, file: saved });
      notifyFoldersChanged(); timing.mark('sync-complete'); backgroundSyncModel.complete(syncId);
    } catch (error) {
      publishLibraryFileMutation({ kind: 'remove', folder, filename: operation.file.name, driveFileId: operation.placeholder.driveFileId });
      notifyFoldersChanged(); timing.mark('failed');
      backgroundSyncModel.fail(syncId, errorMessage(error, 'Upload failed.'), retry);
    } finally {
      pendingUploads.delete(operation.key);
    }
  };
  const workers = Array.from({ length: Math.min(3, created.length) }, async () => {
    while (nextIndex < created.length) { const index = nextIndex; nextIndex += 1; await uploadOne(created[index]); }
  });
  void Promise.all(workers);
  return operations.map((operation) => operation.placeholder);
}

export const foldersApi = {
  list: () => request<FolderInfo[]>('/folders'),
  isRoot: async (name: string) => (await request<FolderInfo[]>('/folders')).some((folder) => folder.name === name && folder.isRoot),
  listRecentBooks: () => request<RecentBookRecord[]>('/folders/recent-books'),
  refresh: () => request<FolderInfo[]>('/folders/refresh', { method: 'POST' }),
  create: createFolder,
  rename: renameFolder,
  renameConfirmed: renameFolder,
  delete: deleteFolder,
  deleteConfirmed: deleteFolder,
  updateColor: updateFolderColorOptimistically,
  listFiles: (folder: string) => request<PdfInfo[]>('/folders/' + encodeURIComponent(folder) + '/files'),
  upload: uploadFilesOptimistically,

  deleteFile,

  moveFile,

  renameFile,

  fileUrl: (folder: string, filename: string, driveFileId?: string | null) => driveFileId
    ? `/api/folders/by-id/${encodeURIComponent(driveFileId)}`
    : localPdfUrl(folder, filename),

  /** Remote thumbnail. With `modifiedAt` and `size` the URL carries the same `v` stamp as a local one. */
  thumbnailUrl: (driveFileId?: string | null, modifiedAt?: string, size?: number) => {
    if (!driveFileId || driveFileId.startsWith('pending-upload-')) return undefined;
    const base = `/api/folders/by-id/${encodeURIComponent(driveFileId)}/thumbnail`;
    const modifiedAtMs = modifiedAt ? Date.parse(modifiedAt) : Number.NaN;
    return accountScopedResourceUrl(Number.isFinite(modifiedAtMs) && typeof size === 'number' && Number.isFinite(size)
      ? `${base}?v=${Math.trunc(modifiedAtMs)}-${Math.trunc(size)}`
      : base);
  },

  /**
   * Cover of a local library file, rendered by the server's thumbnail task. `v` is the
   * file's modification time and size, so the URL changes when the file does and the
   * image can be cached for good.
   */
  localThumbnailUrl: (folder: string, filename: string, modifiedAt?: string, size?: number) => {
    const base = `/api/folders/${encodeURIComponent(folder)}/files/${encodeURIComponent(filename)}/thumbnail`;
    const modifiedAtMs = modifiedAt ? Date.parse(modifiedAt) : Number.NaN;
    return accountScopedResourceUrl(Number.isFinite(modifiedAtMs) && typeof size === 'number' && Number.isFinite(size)
      ? `${base}?v=${Math.trunc(modifiedAtMs)}-${Math.trunc(size)}`
      : base);
  },
};
