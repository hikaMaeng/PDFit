import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { BookmarkRecord } from '../../../common/protocol/bookmarks/index.js';
import { listAllBookmarks, listBookmarks } from '../../api/bookmarks.js';
import { subscribeBookmarkChanges } from '../../model/bookmarkEvents.js';
import { subscribeBookContentChanges } from '../../model/bookContentEvents.js';
import { BookmarkModel, bookmarkLibraryModel } from '../../model/bookmarkModel.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';

export interface ClipBook {
  folder: string;
  filename: string;
  driveFileId?: string;
}

export function useClipCollection(book?: ClipBook) {
  const { folder, filename, driveFileId } = book ?? {};
  const { t } = usePdfitI18n();
  const model = useMemo(() => filename === undefined ? bookmarkLibraryModel : new BookmarkModel(), [folder, filename, driveFileId]);
  useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
  const bookmarks = model.getAll();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback((force = false) => model.refresh(async () => {
    const records = await (folder !== undefined && filename !== undefined
      ? listBookmarks(folder, filename, driveFileId, undefined, { force })
      : listAllBookmarks({ force }));
    if (!force) return records;
    const pending = model.getAll().filter((record) => record.id.startsWith('pending-bookmark-'));
    return [...records, ...pending];
  }), [model, folder, filename, driveFileId]);

  const refreshManually = async () => {
    setError(null);
    try { await refresh(true); }
    catch { setError(t('clipLoadFailed')); }
  };

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeBookmarkChanges((signal) => {
      if (filename !== undefined && (signal.folder !== folder || signal.filename !== filename)) return;
      if (signal.record) model.upsert(signal.record);
      else if (signal.id) model.remove(signal.id);
      else void refresh().catch(() => undefined);
    });
    setLoading(true);
    setError(null);
    void refresh()
      .catch(() => { if (active) setError(t('clipLoadFailed')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; unsubscribe(); };
  }, [model, folder, filename, refresh, t]);

  useEffect(() => {
    if (folder === undefined || filename === undefined) return;
    return subscribeBookContentChanges({ folder, filename, driveFileId }, (kind) => {
      if (kind === 'clip-ocr') void refresh().catch(() => undefined);
    });
  }, [driveFileId, filename, folder, refresh]);

  const hasPendingOcr = useMemo(() => bookmarks.some((record) => record.ocr?.status === 'pending'), [bookmarks]);
  useEffect(() => {
    if (!hasPendingOcr) return;
    // The server reads clips asynchronously. Only query books with pending work.
    const poll = () => {
      if (filename !== undefined) return refresh();
      return model.refresh(async () => {
        const scopeOf = (record: ClipBook) => JSON.stringify([record.folder, record.filename]);
        const pendingBooks = new Map(model.getAll().filter((record) => record.ocr?.status === 'pending')
          .map((record) => [scopeOf(record), record] as const));
        const scopes = await Promise.allSettled([...pendingBooks].map(async ([key, record]) => ({
          key, records: await listBookmarks(record.folder, record.filename),
        })));
        const refreshed = new Set<string>();
        const updates = new Map<string, BookmarkRecord>();
        for (const scope of scopes) {
          if (scope.status !== 'fulfilled') continue;
          refreshed.add(scope.value.key);
          for (const record of scope.value.records) updates.set(record.id, record);
        }
        const next = model.getAll().flatMap((record) => {
          if (record.id.startsWith('pending-bookmark-') || !refreshed.has(scopeOf(record))) return [record];
          const update = updates.get(record.id);
          updates.delete(record.id);
          return update ? [update] : [];
        });
        return [...next, ...updates.values()];
      });
    };
    let active = true;
    let timer: number;
    const deadline = Date.now() + 300_000;
    const schedule = () => {
      if (!active || Date.now() >= deadline) return;
      timer = window.setTimeout(async () => {
        if (!document.hidden) await poll().catch(() => undefined);
        schedule();
      }, 5_000);
    };
    schedule();
    return () => { active = false; window.clearTimeout(timer); };
  }, [filename, hasPendingOcr, model, refresh]);

  return { bookmarks, loading, error, refresh, refreshManually, model };
}
