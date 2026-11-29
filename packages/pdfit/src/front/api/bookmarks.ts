import { createBrowserUuid } from '../browserUuid.js';
import { uiText } from '../i18n/uiText.js';
import { CLIP_COUNT_HEADER, CLIP_COUNT_REVISION_HEADER, type BookClipCount, type BookmarkRecord, type CreateBookmarkRequest, type UpdateBookmarkRequest } from '../../common/protocol/bookmarks/index.js';
import { cacheBookmarkRecord, deleteCachedBookmark, listCachedBookmarks } from '../cache/metadataCache.js';
import { requestWithMetadataOutbox } from '../cache/metadataOutbox.js';
import { pageRevisionHeaders } from './pageRevision.js';

const path = (folder: string, filename: string, driveFileId?: string | null) => `/api/bookmarks/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}${driveFileId ? `?driveFileId=${encodeURIComponent(driveFileId)}` : ''}`;

export async function listAllBookmarks(): Promise<BookmarkRecord[]> {
  const cached = await listCachedBookmarks(); if (cached) return cached;
  const response = await fetch('/api/bookmarks');
  if (!response.ok) throw new Error(uiText("북마크를 불러오지 못했습니다."));
  return response.json() as Promise<BookmarkRecord[]>;
}

export async function listBookmarks(folder: string, filename: string, driveFileId?: string | null): Promise<BookmarkRecord[]> {
  if (!driveFileId) { const cached = await listCachedBookmarks(folder, filename); if (cached) return cached; }
  const response = await fetch(path(folder, filename, driveFileId));
  if (!response.ok) throw new Error(uiText("북마크를 불러오지 못했습니다."));
  return response.json() as Promise<BookmarkRecord[]>;
}

export async function createBookmark(folder: string, filename: string, request: CreateBookmarkRequest, driveFileId?: string | null, revision?: string | null): Promise<BookmarkRecord> {
  const operationId = request.operationId ?? createBrowserUuid();
  const response = await requestWithMetadataOutbox({ operationId, url: path(folder, filename, driveFileId), method: 'POST', headers: { 'Content-Type': 'application/json', ...pageRevisionHeaders(revision) }, body: JSON.stringify({ ...request, operationId }) });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(payload?.error ? uiText("북마크를 저장하지 못했습니다: {p0}", { p0: payload.error }) : uiText("북마크를 저장하지 못했습니다 ({p0}).", { p0: response.status }));
  }
  const record = await response.json() as BookmarkRecord; await cacheBookmarkRecord(record); return record;
}

export async function updateBookmark(id: string, request: UpdateBookmarkRequest): Promise<BookmarkRecord> {
  const response = await requestWithMetadataOutbox({ coalesceKey: `bookmark:update:${id}`, url: `/api/bookmarks/${encodeURIComponent(id)}`, method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
  if (!response.ok) throw new Error(uiText("북마크를 수정하지 못했습니다."));
  const record = await response.json() as BookmarkRecord; await cacheBookmarkRecord(record); return record;
}

export async function deleteBookmark(id: string): Promise<BookClipCount | undefined> {
  await deleteCachedBookmark(id);
  const response = await requestWithMetadataOutbox({ coalesceKey: `bookmark:delete:${id}`, url: `/api/bookmarks/${encodeURIComponent(id)}`, method: 'DELETE' });
  if (!response.ok) throw new Error(uiText("북마크를 삭제하지 못했습니다."));
  const count = response.headers.get(CLIP_COUNT_HEADER);
  const revision = response.headers.get(CLIP_COUNT_REVISION_HEADER);
  if (count !== null && revision !== null) return { clipCount: Number(count), clipCountRevision: Number(revision) };
}

/** Queues the clip's text to be read again (local runtime). The record turns `pending`. */
export async function retryBookmarkOcr(id: string): Promise<void> {
  const response = await fetch(`/api/bookmarks/${encodeURIComponent(id)}/ocr`, { method: 'POST' });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(payload?.error ?? `HTTP ${response.status}`);
  }
}
