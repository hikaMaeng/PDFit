import { memo, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { Box } from '@mui/material';
import type { PdfGpuViewerController } from '@pdfgpu/core';
import type { BookmarkRecord } from '../../../common/protocol/bookmarks/index.js';
import { BookmarkRegion } from './BookmarkRegion.js';
import type { ClipTools } from './BookmarkActions.js';
import { waitForCaptureDetail } from './usePdfBookmarks.js';

type Props = {
  controller: PdfGpuViewerController;
  visiblePages: readonly number[];
  bookmarks: readonly BookmarkRecord[];
  recentId: string | null;
  tools: ClipTools;
  viewport: HTMLDivElement;
  interactive: boolean;
};

/** Scroll moves existing clip nodes. React reconciles when the visible clip records change. */
export const BookmarkOverlayLayer = memo(function BookmarkOverlayLayer({ controller, visiblePages, bookmarks, recentId, tools, viewport, interactive }: Props) {
  const elements = useRef(new Map<string, HTMLElement>());
  const pages = useMemo(() => {
    const index = new Map<number, BookmarkRecord[]>();
    for (const bookmark of bookmarks) {
      if (bookmark.pageDeleted) continue;
      const list = index.get(bookmark.pageIndex);
      if (list) list.push(bookmark);
      else index.set(bookmark.pageIndex, [bookmark]);
    }
    return index;
  }, [bookmarks]);
  const clips = useMemo(() => visiblePages.flatMap((page) => pages.get(page) ?? []), [pages, visiblePages]);

  useLayoutEffect(() => {
    if (!clips.length) return;
    const project = () => {
      const transforms = new Map<number, ReturnType<PdfGpuViewerController['getPageTransform']>>();
      for (const bookmark of clips) {
        const { pageIndex, rect } = bookmark;
        const element = elements.current.get(bookmark.id);
        if (!element) continue;
        if (!transforms.has(pageIndex)) transforms.set(pageIndex, controller.getPageTransform(pageIndex));
        const transform = transforms.get(pageIndex);
        element.hidden = !transform;
        if (!transform) continue;
        const { a, b, c, d, e, f } = transform;
        element.style.width = `${rect.width * Math.hypot(a, b)}px`;
        element.style.height = `${rect.height * Math.hypot(c, d)}px`;
        const x = e + a * rect.x + c * rect.y;
        const y = f + b * rect.x + d * rect.y;
        const right = x + rect.width * Math.hypot(a, b);
        const bottom = y + rect.height * Math.hypot(c, d);
        element.style.setProperty('--clip-actions-right', Math.max(right - viewport.clientWidth + 3, Math.min(0, right - 118)) + 'px');
        element.style.setProperty('--clip-actions-top', bottom + 42 > viewport.clientHeight ? 'calc(100% - 48px)' : '100%');
        element.style.transform = `translate(${x}px, ${y}px) rotate(${Math.atan2(b, a)}rad)`;
      }
    };
    project();
    return controller.subscribeViewport(project);
  }, [clips, controller, viewport]);

  if (!clips.length) return null;
  return <Box data-testid="bookmark-overlay-layer" sx={{ position: 'absolute', inset: 0, zIndex: 3, overflow: 'hidden', pointerEvents: 'none' }}>
    {clips.map((item) => {
      const pageElement = () => viewport.querySelector(`[data-pdfgpu-page-shell][data-page-index="${item.pageIndex}"]`);
      return <Box key={item.id} ref={(element: HTMLElement | null) => {
        if (element) elements.current.set(item.id, element);
        else elements.current.delete(item.id);
      }} data-testid="bookmark-page-overlay" sx={{ position: 'absolute', top: 0, left: 0, transformOrigin: '0 0',
        '&:hover, &:focus-within': { zIndex: 1 } }}>
        <BookmarkRegion item={item} tools={tools} interactive={interactive} recent={recentId === item.id} pageElement={pageElement}
          capture={async (rect, page) => {
            const read = () => {
              const current = pageElement()?.getBoundingClientRect();
              if (!current || current.width !== page.width || current.height !== page.height) throw new Error('Page changed');
              const origin = viewport.getBoundingClientRect();
              const start = { x: current.left - origin.left + rect.x, y: current.top - origin.top + rect.y };
              return controller.captureRegion(start, { x: start.x + rect.width, y: start.y + rect.height }, { minSize: 1 });
            };
            const result = await read().catch(async (error) => {
              if (error?.code !== 'high-resolution-not-ready' || !await waitForCaptureDetail(controller)) throw error;
              return read();
            });
            return { rect: result.rect, pageIndex: result.pageIndex, imageMimeType: result.mimeType, imageBase64: result.imageBase64 };
          }} />
      </Box>;
    })}
  </Box>;
});

export function BookmarkCapturePreview({ previewRef }: { previewRef: RefObject<HTMLDivElement | null> }) {
  return <Box ref={previewRef} hidden data-testid="bookmark-drag-preview" sx={{ position: 'absolute', top: 0, left: 0, zIndex: 3, pointerEvents: 'none', boxSizing: 'border-box', border: '2px dashed #f59e0b', bgcolor: 'rgba(245, 158, 11, 0.18)' }} />;
}
