import type { PdfGpuViewerController } from '@pdfgpu/core';
import { useEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from 'react';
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
  const initialScroll = useRef<{ controller: PdfGpuViewerController; left: number } | null>(null);

  useEffect(() => {
    if (uiHidden) model.setEnabled(false);
  }, [model, uiHidden]);

  const reset = () => {
    const viewport = viewportRef.current;
    const scroll = initialScroll.current;
    if (viewport && scroll?.controller === controller) {
      viewport.scrollLeft = scroll.left;
    }
    initialScroll.current = null;
    model.position.moveTo(0, 0);
  };

  const align = (side: 'left' | 'right') => {
    const frame = frameRef.current;
    const viewport = viewportRef.current;
    if (!controller || !frame || !viewport) return;
    const state = controller.getState();
    const page = state.activePage ?? 1;
    const row = state.viewMode === 'spread' ? spreadRowPages(page, state.pageCount, state.spreadPairing) : [page];
    const bounds = row.map((number) => viewport.querySelector(`[data-pdfgpu-page-shell][data-page-index="${number - 1}"]`)?.getBoundingClientRect());
    if (!bounds.length || !bounds.every((rect): rect is DOMRect => Boolean(rect))) return;

    const viewLeft = viewport.getBoundingClientRect().left;
    const scrollLeft = viewport.scrollLeft;
    const edge = (side === 'left' ? Math.min(...bounds.map((rect) => rect.left)) : Math.max(...bounds.map((rect) => rect.right))) - viewLeft + scrollLeft;

    // Bring an overflowing edge inside PDFGPU's composited viewport first.
    const viewportEdge = side === 'left' ? 0 : viewport.clientWidth;
    viewport.scrollLeft = edge - viewportEdge;
    if (viewport.scrollLeft !== scrollLeft && initialScroll.current?.controller !== controller) {
      initialScroll.current = { controller, left: scrollLeft };
    }
    const frameEdge = side === 'left' ? 0 : frame.clientWidth;
    model.position.moveTo(frameEdge - edge + viewport.scrollLeft, model.position.y);
  };

  return { model, enabled, frameRef, reset, align };
}
