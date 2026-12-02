import { createBrowserUuid } from '../browserUuid.js';
import { uiText } from '../i18n/uiText.js';
import type { BookmarkRecord, CreateBookmarkRequest, UpdateBookmarkRequest } from '../../common/protocol/bookmarks/index.js';
import { createBookmark, deleteBookmark, updateBookmark } from '../api/bookmarks.js';
import { cacheBookmarkRecord, deleteCachedBookmark } from '../cache/metadataCache.js';
import { publishBookmarkChange } from './bookmarkEvents.js';
import { publishBookContentChange } from './bookContentEvents.js';
import { publishBookClipCount } from './bookClipCountModel.js';
import { beginMutationPerformance } from './mutationPerformance.js';
import { backgroundSyncModel } from './backgroundSyncModel.js';

export interface BookmarkMutationHooks {
  upsert(record: BookmarkRecord): void;
  remove(id: string): void;
  failed?(message: string, retry: () => void): void;
}

export interface BookmarkMutationResult {
  optimistic: BookmarkRecord;
  completion: Promise<boolean>;
}

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof TypeError && error.message === 'Failed to fetch') {
    return uiText("서버에 연결할 수 없습니다. 잠시 후 재시도하세요.");
  }
  return error instanceof Error ? error.message : fallback;
}

export function createBookmarkOptimistically(
  folder: string,
  filename: string,
  input: CreateBookmarkRequest,
  hooks: BookmarkMutationHooks,
  driveFileId?: string | null,
  revision?: string | null,
): BookmarkMutationResult {
  const operationId = input.operationId ?? createBrowserUuid();
  const timestamp = new Date().toISOString();
  const optimistic: BookmarkRecord = {
    id: `pending-bookmark-${operationId}`,
    folder,
    filename,
    pageIndex: input.pageIndex,
    rect: input.rect,
    borderColor: input.borderColor,
    fillColor: input.fillColor ?? null,
    fillOpacity: input.fillOpacity ?? 0,
    comment: input.comment ?? null,
    imageMimeType: input.imageMimeType,
    imageUrl: `data:${input.imageMimeType};base64,${input.imageBase64.replace(/^data:[^,]+,/, '')}`,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const timing = beginMutationPerformance('bookmark.create', operationId);
  const retry = () => { createBookmarkOptimistically(folder, filename, { ...input, operationId }, hooks, driveFileId, revision); };
  const syncId = backgroundSyncModel.begin('Saving bookmark', retry);
  hooks.upsert(optimistic);
  publishBookmarkChange({ folder, filename, kind: 'created', record: optimistic });
  timing.mark('ui');

  const synchronize = async (): Promise<boolean> => {
    try {
      await cacheBookmarkRecord(optimistic);
      timing.mark('indexeddb');
      timing.mark('request-start');
      backgroundSyncModel.syncing(syncId);
      const saved = await createBookmark(folder, filename, { ...input, operationId }, driveFileId, revision);
      timing.mark('server-response');
      await deleteCachedBookmark(optimistic.id);
      hooks.remove(optimistic.id);
      hooks.upsert(saved);
      publishBookmarkChange({ folder, filename, kind: 'deleted', id: optimistic.id });
      publishBookmarkChange({ folder, filename, kind: 'created', record: saved });
      if (saved.bookClipCount) publishBookClipCount(saved, saved.bookClipCount);
      timing.mark('sync-complete');
      backgroundSyncModel.complete(syncId);
      return true;
    } catch (error) {
      await deleteCachedBookmark(optimistic.id).catch(() => undefined);
      hooks.remove(optimistic.id);
      publishBookmarkChange({ folder, filename, kind: 'deleted', id: optimistic.id });
      hooks.failed?.(errorMessage(error, uiText("북마크를 저장하지 못했습니다.")), retry);
      backgroundSyncModel.fail(syncId, errorMessage(error, uiText("북마크를 저장하지 못했습니다.")), retry);
      timing.mark('failed');
      return false;
    }
  };
  return { optimistic, completion: synchronize() };
}

export function updateBookmarkOptimistically(
  current: BookmarkRecord,
  update: UpdateBookmarkRequest,
  hooks: BookmarkMutationHooks,
): BookmarkMutationResult {
  const optimistic = { ...current, ...update, updatedAt: new Date().toISOString() };
  const timing = beginMutationPerformance('bookmark.update');
  const retry = () => { updateBookmarkOptimistically(current, update, hooks); };
  const syncId = backgroundSyncModel.begin('Saving bookmark', retry);
  hooks.upsert(optimistic);
  publishBookmarkChange({ folder: current.folder, filename: current.filename, kind: 'updated', record: optimistic });
  timing.mark('ui');
  const synchronize = async (): Promise<boolean> => {
    try {
      await cacheBookmarkRecord(optimistic);
      timing.mark('indexeddb');
      timing.mark('request-start');
      backgroundSyncModel.syncing(syncId);
      const saved = await updateBookmark(current.id, update);
      timing.mark('server-response');
      hooks.upsert(saved);
      publishBookmarkChange({ folder: saved.folder, filename: saved.filename, kind: 'updated', record: saved });
      timing.mark('sync-complete');
      backgroundSyncModel.complete(syncId);
      return true;
    } catch (error) {
      await cacheBookmarkRecord(current).catch(() => undefined);
      hooks.upsert(current);
      publishBookmarkChange({ folder: current.folder, filename: current.filename, kind: 'updated', record: current });
      hooks.failed?.(errorMessage(error, uiText("북마크를 수정하지 못했습니다.")), retry);
      backgroundSyncModel.fail(syncId, errorMessage(error, uiText("북마크를 수정하지 못했습니다.")), retry);
      timing.mark('failed');
      return false;
    }
  };
  return { optimistic, completion: synchronize() };
}

export function deleteBookmarkOptimistically(record: BookmarkRecord, hooks: BookmarkMutationHooks): BookmarkMutationResult {
  const timing = beginMutationPerformance('bookmark.delete');
  const retry = () => { deleteBookmarkOptimistically(record, hooks); };
  const syncId = backgroundSyncModel.begin('Deleting bookmark', retry);
  hooks.remove(record.id);
  publishBookmarkChange({ folder: record.folder, filename: record.filename, kind: 'deleted', id: record.id });
  timing.mark('ui');
  const synchronize = async (): Promise<boolean> => {
    try {
      await deleteCachedBookmark(record.id);
      timing.mark('indexeddb');
      timing.mark('request-start');
      backgroundSyncModel.syncing(syncId);
      const count = await deleteBookmark(record.id);
      if (record.comment) publishBookContentChange(record, 'clip-memo');
      if (record.ocr) publishBookContentChange(record, 'clip-ocr');
      if (count) publishBookClipCount(record, count);
      timing.mark('server-response');
      timing.mark('sync-complete');
      backgroundSyncModel.complete(syncId);
      return true;
    } catch (error) {
      await cacheBookmarkRecord(record).catch(() => undefined);
      hooks.upsert(record);
      publishBookmarkChange({ folder: record.folder, filename: record.filename, kind: 'created', record });
      hooks.failed?.(errorMessage(error, uiText("북마크를 삭제하지 못했습니다.")), retry);
      backgroundSyncModel.fail(syncId, errorMessage(error, uiText("북마크를 삭제하지 못했습니다.")), retry);
      timing.mark('failed');
      return false;
    }
  };
  return { optimistic: record, completion: synchronize() };
}
