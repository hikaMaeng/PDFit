import type { PdfGpuViewerController } from '@pdfgpu/core';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from 'react';
import { CanvasMoveModel, dragScroll, type CanvasPan } from '../../model/canvasPosition.js';
import { spreadRowPages } from '../../viewer/spreadPairing.js';

export function useCanvasMove(
  documentId: string,
  controller: PdfGpuViewerController | null,
  viewportRef: RefObject<HTMLDivElement | null>,
  uiHidden: boolean,
) {
  const model = useMemo(() => new CanvasMoveModel(), [documentId]);
  const enabled = useSyncExternalStore(model.subscribe, model.isEnabled, model.isEnabled);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const scroll = useMemo(() => new CanvasScroll(), [documentId, controller]);

  useEffect(() => {
    if (uiHidden) model.setEnabled(false);
  }, [model, uiHidden]);

  const reset = useCallback(() => {
    scroll.reset();
    model.position.moveTo(0, 0);
  }, [model, scroll]);

  const measure = useCallback(() => {
    const frame = frameRef.current;
    const preview = frame?.querySelector<HTMLElement>('[data-testid="pdf-startup-preview"]');
    const viewport = preview ?? viewportRef.current;
    if (!frame || !viewport) return;
    const state = controller?.getState();
    const page = state?.activePage ?? 1;
    const row = state?.viewMode === 'spread' ? spreadRowPages(page, state.pageCount, state.spreadPairing) : [page];
    const bounds = preview
      ? Array.from(preview.querySelectorAll('[data-preview-current-row] img'), image => image.getBoundingClientRect())
      : row.map(number => viewport.querySelector(`[data-pdfgpu-page-shell][data-page-index="${number - 1}"]`)?.getBoundingClientRect());
    if (!bounds.length || !bounds.every((rect): rect is DOMRect => Boolean(rect))) return;

    const rect = viewport.getBoundingClientRect();
    const x = viewport.scrollLeft - rect.left;
    const y = viewport.scrollTop - rect.top;
    const continuous = (preview?.dataset.previewScroll ?? state?.scrollMode) === 'continuous';
    return {
      frame, viewport,
      left: Math.min(...bounds.map(r => r.left)) + x,
      right: Math.max(...bounds.map(r => r.right)) + x,
      top: continuous ? 0 : Math.min(...bounds.map(r => r.top)) + y,
      bottom: continuous ? viewport.scrollHeight : Math.max(...bounds.map(r => r.bottom)) + y,
    };
  }, [controller, viewportRef]);

  const beginPan = useCallback(() => {
    const row = measure();
    if (row) return scroll.begin(row);
  }, [measure, scroll]);

  const beginTouchPan = useCallback((origin: { e: number; f: number }) => {
    const row = measure();
    if (row) return scroll.pinch(row, origin);
  }, [measure, scroll]);

  useEffect(() => {
    if (!controller) return;
    let layout = '';
    return controller.subscribeViewport(() => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      const { zoom, viewMode, scrollMode, spreadPairing } = controller.getState();
      const next = [zoom, viewMode, scrollMode, spreadPairing, viewport.clientWidth, viewport.clientHeight].join('/');
      const changed = layout !== next;
      layout = next;
      if (changed) scroll.forget();
      const { x, y } = model.position;
      if ((!x && !y) || frameRef.current?.dataset.canvasDragging || (!changed && scroll.matches(viewport))) return;
      // A zoom or a page turn can put hidden content behind an existing margin.
      const row = measure();
      if (row?.viewport === viewport) scroll.reflow(row, model.position);
    });
  }, [controller, measure, model, scroll, viewportRef]);

  const align = useCallback((side: 'left' | 'right') => {
    const row = measure();
    if (!row) return;
    const { frame, viewport } = row;
    const edge = row[side];

    // Bring an overflowing edge inside PDFGPU's composited viewport first.
    const viewportEdge = side === 'left' ? 0 : viewport.clientWidth;
    scroll.move(viewport, edge - viewportEdge, viewport.scrollTop);
    const frameEdge = side === 'left' ? 0 : frame.clientWidth;
    model.position.moveTo(frameEdge - edge + viewport.scrollLeft, model.position.y);
  }, [measure, model, scroll]);

  return useMemo(() => ({ model, enabled, frameRef, reset, align, beginPan, beginTouchPan }),
    [model, enabled, reset, align, beginPan, beginTouchPan]);
}

type CanvasBounds = { viewport: HTMLElement; left: number; right: number; top: number; bottom: number };

export class CanvasScroll {
  private saved?: { viewport: HTMLElement; left: number; top: number; lastLeft: number; lastTop: number };

  matches(viewport: HTMLElement) {
    return this.saved?.viewport === viewport && this.saved.lastLeft === viewport.scrollLeft && this.saved.lastTop === viewport.scrollTop;
  }

  forget() {
    this.saved = undefined;
  }

  reflow(row: CanvasBounds, position: CanvasMoveModel['position']) {
    const consumed = this.begin(row)(position.x, position.y);
    position.moveTo(position.x - consumed.x, position.y - consumed.y);
  }

  // setZoom updates the page transforms immediately, but the DOM shells
  // still have the previous dimensions until the next PDFGPU frame.
  pinch({ viewport, left, right, top, bottom }: CanvasBounds, origin: { e: number; f: number }) {
    const x = viewport.scrollLeft + origin.e;
    const y = viewport.scrollTop + origin.f;
    return (transform: { e: number; f: number }, scale: number) => {
      const dx = viewport.scrollLeft + transform.e - x * scale;
      const dy = viewport.scrollTop + transform.f - y * scale;
      return this.begin({ viewport, left: left * scale + dx, right: right * scale + dx,
        top: top * scale + dy, bottom: bottom * scale + dy });
    };
  }

  begin({ viewport, left, right, top, bottom }: CanvasBounds): CanvasPan {
    const { scrollLeft, scrollTop, clientWidth, clientHeight } = viewport;
    return (dx, dy) => {
      const x = dragScroll(scrollLeft, left, right, clientWidth, dx);
      const y = dragScroll(scrollTop, top, bottom, clientHeight, dy);
      this.move(viewport, x, y);
      return { x: scrollLeft - x, y: scrollTop - y };
    };
  }

  move(viewport: HTMLElement, x: number, y: number) {
    const { scrollLeft, scrollTop } = viewport;
    if (scrollLeft === x && scrollTop === y) return;
    if (this.saved?.viewport !== viewport) {
      this.saved = { viewport, left: scrollLeft, top: scrollTop, lastLeft: scrollLeft, lastTop: scrollTop };
    }
    const saved = this.saved;
    if (saved.lastLeft !== scrollLeft) saved.left = scrollLeft;
    if (saved.lastTop !== scrollTop) saved.top = scrollTop;
    if (scrollLeft !== x) viewport.scrollLeft = x;
    if (scrollTop !== y) viewport.scrollTop = y;
    saved.lastLeft = viewport.scrollLeft;
    saved.lastTop = viewport.scrollTop;
  }

  reset() {
    const saved = this.saved;
    this.saved = undefined;
    if (!saved?.viewport.isConnected) return;
    // Never undo later navigation or a wheel scroll.
    const { viewport } = saved;
    if (viewport.scrollLeft === saved.lastLeft) viewport.scrollLeft = saved.left;
    if (viewport.scrollTop === saved.lastTop) viewport.scrollTop = saved.top;
  }
}
