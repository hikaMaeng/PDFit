import { uiText } from '../../i18n/uiText.js';
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { PdfGpuCaptureResult, PdfGpuViewerController } from '@pdfgpu/core';
import type { BookmarkRecord, UpdateBookmarkRequest } from '../../../common/protocol/bookmarks/index.js';

type Point = { x: number; y: number };
type Options = {
  enabled: boolean;
  controller: PdfGpuViewerController | null;
  bookmarks: BookmarkRecord[];
  onCaptured?: (capture: PdfGpuCaptureResult) => Promise<BookmarkRecord | void>;
  onSelectionFinished: () => void;
  onUpdated?: (id: string, request: UpdateBookmarkRequest) => Promise<void>;
  onDeleted?: (id: string) => Promise<void>;
};

async function waitForCaptureDetail(controller: PdfGpuViewerController, timeoutMs = 12000): Promise<boolean> {
  if (controller.getState().renderQuality !== 'preview') return true;
  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe: () => void = () => undefined;
    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.queueMicrotask(() => unsubscribe());
      resolve(ready);
    };
    const timer = window.setTimeout(() => finish(false), timeoutMs);
    unsubscribe = controller.subscribe((state) => { if (state.renderQuality !== 'preview') finish(true); });
  });
}

/** Owns bookmark capture gestures, notices, editing, and deletion state. */
export function usePdfBookmarks({ enabled, controller, bookmarks, onCaptured, onSelectionFinished, onUpdated, onDeleted }: Options) {
  const captureStartRef = useRef<{ start: Point; origin: Point; pointerId: number } | null>(null);
  const capturePreviewRef = useRef<HTMLDivElement>(null);
  const suppressClickRef = useRef(false);
  const recentTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [captureNotice, setCaptureNotice] = useState<{ message: string; error: boolean } | null>(null);
  const [recentId, setRecentId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [changes, setChanges] = useState<UpdateBookmarkRequest>({});
  const editing = editingId ? bookmarks.find(({ id }) => id === editingId) ?? null : null;
  const draft = { borderColor: editing?.borderColor, fillColor: editing?.fillColor,
    fillOpacity: editing?.fillOpacity, comment: editing?.comment, ...changes };
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (editingId && !editing) setEditingId(null);
  }, [editing, editingId]);

  useEffect(() => () => {
    if (recentTimerRef.current !== null) window.clearTimeout(recentTimerRef.current);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
  }, []);

  const cancelCapture = useCallback(() => {
    captureStartRef.current = null;
    if (capturePreviewRef.current) capturePreviewRef.current.hidden = true;
  }, []);

  useEffect(() => {
    if (!enabled) cancelCapture();
  }, [cancelCapture, enabled]);

  const updateCapturePreview = useCallback((start: Point, end: Point) => {
    const preview = capturePreviewRef.current;
    if (!preview) return;
    preview.style.transform = `translate(${Math.min(start.x, end.x)}px, ${Math.min(start.y, end.y)}px)`;
    preview.style.width = `${Math.abs(end.x - start.x)}px`;
    preview.style.height = `${Math.abs(end.y - start.y)}px`;
    preview.hidden = false;
  }, []);

  const showNotice = useCallback((message: string, error: boolean) => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    setCaptureNotice({ message, error });
    noticeTimerRef.current = window.setTimeout(() => { noticeTimerRef.current = null; setCaptureNotice(null); }, error ? 4200 : 2200);
  }, []);

  const pointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!enabled || !onCaptured || captureBusy || !event.isPrimary || event.button !== 0) return;
    const target = event.target;
    if (target instanceof Element && target.closest('button, input, textarea, select, [role="button"], [role="dialog"]')) return;
    // Focusing the viewport on mouse-down can scroll the page during the drag.
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const start = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    captureStartRef.current = { start, origin: { x: rect.left, y: rect.top }, pointerId: event.pointerId };
    updateCapturePreview(start, start);
    event.currentTarget.setPointerCapture(event.pointerId);
  }, [captureBusy, enabled, onCaptured, updateCapturePreview]);

  const pointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!enabled) return;
    const drag = captureStartRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    updateCapturePreview(drag.start, { x: event.clientX - drag.origin.x, y: event.clientY - drag.origin.y });
  }, [enabled, updateCapturePreview]);

  const pointerUp = useCallback(async (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = captureStartRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    cancelCapture();
    if (!enabled || !controller) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const start = { x: drag.start.x + drag.origin.x - rect.left, y: drag.start.y + drag.origin.y - rect.top };
    const end = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    if (Math.abs(end.x - start.x) < 8 || Math.abs(end.y - start.y) < 8) return;
    const points = [start, end];
    const samePage = controller.getState().visiblePages.some((index) => {
      const page = event.currentTarget.querySelector(`[data-pdfgpu-page-shell][data-page-index="${index}"]`)?.getBoundingClientRect();
      return page && points.every(({ x, y }) => x + rect.left >= page.left && x + rect.left <= page.right && y + rect.top >= page.top && y + rect.top <= page.bottom);
    });
    if (!samePage) {
      showNotice(uiText("한 페이지 안에서 북마크 영역을 드래그하세요."), true);
      return;
    }
    suppressClickRef.current = true;
    setCaptureBusy(true);
    onSelectionFinished();
    try {
      let capture: PdfGpuCaptureResult;
      try {
        capture = await controller.captureRegion(start, end, { minSize: 8 });
      } catch (error) {
        if ((error as { code?: string }).code !== 'high-resolution-not-ready' || !await waitForCaptureDetail(controller)) throw error;
        capture = await controller.captureRegion(start, end, { minSize: 8 });
      }
      const created = await onCaptured?.(capture);
      if (created) {
        if (recentTimerRef.current !== null) window.clearTimeout(recentTimerRef.current);
        setRecentId(created.id);
        recentTimerRef.current = window.setTimeout(() => { recentTimerRef.current = null; setRecentId((current) => current === created.id ? null : current); }, 3200);
        showNotice(uiText("북마크가 저장되었습니다."), false);
      }
    } catch (error) {
      const code = (error as { code?: string }).code;
      const message = error instanceof Error ? error.message : 'Bookmark capture failed';
      const userMessage = code === 'capture-too-small' ? uiText("북마크 영역을 조금 더 크게 드래그하세요.")
        : code === 'invalid-coordinates' ? uiText("한 페이지 안에서 북마크 영역을 드래그하세요.")
          : code === 'high-resolution-not-ready' || message.includes('high-resolution') ? uiText("고해상도 페이지를 불러오는 중입니다. 잠시 후 다시 시도하세요.")
            : uiText("북마크를 저장하지 못했습니다. {p0}", { p0: message });
      showNotice(userMessage, true);
    } finally {
      setCaptureBusy(false);
    }
  }, [cancelCapture, controller, enabled, onCaptured, onSelectionFinished, showNotice]);

  const openEditor = useCallback((bookmark: BookmarkRecord) => {
    setEditingId(bookmark.id);
    setChanges({});
  }, []);

  const patchDraft = (patch: UpdateBookmarkRequest) => setChanges((current) => ({ ...current, ...patch }));
  const closeEditor = () => setEditingId(null);
  const saveEditor = useCallback(async () => {
    if (!editing) return;
    if (onUpdated && Object.keys(changes).length) await onUpdated(editing.id, changes);
    setEditingId((current) => current === editing.id ? null : current);
  }, [changes, editing, onUpdated]);

  const deleteItem = useCallback(async (id: string) => {
    if (!onDeleted || deletingId) return;
    setDeletingId(id);
    try { await onDeleted(id); } finally { setDeletingId(null); }
  }, [deletingId, onDeleted]);

  const suppressCaptureClick = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  return { capturePreviewRef, captureBusy, captureNotice, recentId, editing, closeEditor, draft, patchDraft, deletingId, pointerDown, pointerMove, pointerUp, cancelCapture, suppressCaptureClick, openEditor, saveEditor, deleteItem };
}
