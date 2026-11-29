import { memo, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { Box, CircularProgress, IconButton, Tooltip } from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import type { PdfGpuViewerController } from '@pdfgpu/core';
import type { BookmarkRecord } from '../../../common/protocol/bookmarks/index.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';

type Props = {
  controller: PdfGpuViewerController;
  visiblePages: readonly number[];
  bookmarks: readonly BookmarkRecord[];
  recentId: string | null;
  deletingId: string | null;
  onDelete: (id: string) => void;
};

/** Scroll moves existing clip nodes. React reconciles when the visible clip records change. */
export const BookmarkOverlayLayer = memo(function BookmarkOverlayLayer({ controller, visiblePages, bookmarks, recentId, deletingId, onDelete }: Props) {
  const { ui } = usePdfitI18n();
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
        element.style.transform = `translate(${x}px, ${y}px) rotate(${Math.atan2(b, a)}rad)`;
      }
    };
    project();
    return controller.subscribeViewport(project);
  }, [clips, controller]);

  if (!clips.length) return null;
  const deleteLabel = ui('북마크 삭제');
  return <Box data-testid="bookmark-overlay-layer" sx={{ position: 'absolute', inset: 0, zIndex: 3, overflow: 'hidden', pointerEvents: 'none' }}>
    {clips.map((bookmark) => <Tooltip key={bookmark.id} title={bookmark.comment ?? ''} disableHoverListener={!bookmark.comment}>
      <Box ref={(element: HTMLElement | null) => {
        if (element) elements.current.set(bookmark.id, element);
        else elements.current.delete(bookmark.id);
      }} data-testid="bookmark-page-overlay" sx={{ position: 'absolute', top: 0, left: 0, boxSizing: 'border-box', border: `2px solid ${bookmark.borderColor}`, transformOrigin: '0 0', pointerEvents: 'auto', zIndex: 2 }}>
        {bookmark.fillColor && <Box sx={{ position: 'absolute', inset: 0, bgcolor: bookmark.fillColor, opacity: bookmark.fillOpacity ?? 0.2, pointerEvents: 'none' }} />}
        <IconButton data-testid="bookmark-overlay-delete" aria-label={deleteLabel} title={deleteLabel} size="small" color="error" disabled={deletingId === bookmark.id} onClick={(event) => { event.stopPropagation(); onDelete(bookmark.id); }} sx={{ position: 'absolute', top: 2, right: 2, p: 0.2, opacity: recentId === bookmark.id ? 1 : 0.4, transform: recentId === bookmark.id ? 'scale(1.12)' : 'scale(1)', transformOrigin: 'top right', transition: recentId === bookmark.id ? 'none' : 'opacity 2.4s ease, transform 2.4s ease', bgcolor: 'rgba(10,10,12,.55)', zIndex: 3, '&:hover': { opacity: 0.9, bgcolor: 'rgba(10,10,12,.82)' } }}>
          {deletingId === bookmark.id ? <CircularProgress size={16} /> : <DeleteOutlineIcon sx={{ fontSize: 18 }} />}
        </IconButton>
      </Box>
    </Tooltip>)}
  </Box>;
});

export function BookmarkCapturePreview({ previewRef }: { previewRef: RefObject<HTMLDivElement | null> }) {
  return <Box ref={previewRef} hidden data-testid="bookmark-drag-preview" sx={{ position: 'absolute', top: 0, left: 0, zIndex: 3, pointerEvents: 'none', boxSizing: 'border-box', border: '2px dashed #f59e0b', bgcolor: 'rgba(245, 158, 11, 0.18)' }} />;
}
