import type { PdfGpuViewerController } from '@pdfgpu/core';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from 'react';
import { CanvasMoveModel } from '../../model/canvasPosition.js';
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
  const initialScroll = useRef<{ viewport: HTMLElement; left: number } | null>(null);

  useEffect(() => {
    if (uiHidden) model.setEnabled(false);
  }, [model, uiHidden]);

  const reset = useCallback(() => {
    const scroll = initialScroll.current;
    if (scroll?.viewport.isConnected) scroll.viewport.scrollLeft = scroll.left;
    initialScroll.current = null;
    model.position.moveTo(0, 0);
  }, [model]);

  const align = useCallback((side: 'left' | 'right') => {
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

    const viewLeft = viewport.getBoundingClientRect().left;
    const scrollLeft = viewport.scrollLeft;
    const edge = (side === 'left' ? Math.min(...bounds.map((rect) => rect.left)) : Math.max(...bounds.map((rect) => rect.right))) - viewLeft + scrollLeft;

    // Bring an overflowing edge inside PDFGPU's composited viewport first.
    const viewportEdge = side === 'left' ? 0 : viewport.clientWidth;
    viewport.scrollLeft = edge - viewportEdge;
    if (viewport.scrollLeft !== scrollLeft && initialScroll.current?.viewport !== viewport) {
      initialScroll.current = { viewport, left: scrollLeft };
    }
    const frameEdge = side === 'left' ? 0 : frame.clientWidth;
    model.position.moveTo(frameEdge - edge + viewport.scrollLeft, model.position.y);
  }, [controller, model, viewportRef]);

  return useMemo(() => ({ model, enabled, frameRef, reset, align }), [model, enabled, reset, align]);
}
