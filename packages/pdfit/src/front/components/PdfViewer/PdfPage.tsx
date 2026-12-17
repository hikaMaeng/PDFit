import React, { useEffect, useRef, useState } from 'react';
import type { PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { Box, CircularProgress } from '@mui/material';
import { BookmarkRegion } from '../PdfGpuViewer/BookmarkRegion.js';
import type { ClipTools } from '../PdfGpuViewer/BookmarkActions.js';
import type { BookmarkRecord } from '../../../common/protocol/bookmarks/index.js';
import { toPdfJsViewportScale } from './pdfDisplayScale.js';

interface Props {
  page: PDFPageProxy;
  scale: number;
  pageNumber: number;
  eager?: boolean;
  onVisible?: (pageNumber: number) => void;
  noMargin?: boolean;
  inverted?: boolean;
  bookmarks?: BookmarkRecord[];
  clipTools?: ClipTools;
  interactive?: boolean;
  /** Called when rendering this page fails for a reason other than cancellation. */
  onRenderError?: (page: PDFPageProxy) => void;
}

// Keep a few recently painted pages across paged/continuous layout remounts.
// See docs/internals.md#viewer-mode-transitions.
const renderedPageCache = new Map<PDFPageProxy, HTMLCanvasElement>();
const RENDERED_PAGE_CACHE_LIMIT = 6;

function rememberRenderedPage(page: PDFPageProxy, canvas: HTMLCanvasElement): void {
  const snapshot = document.createElement('canvas');
  snapshot.width = canvas.width;
  snapshot.height = canvas.height;
  snapshot.getContext('2d')?.drawImage(canvas, 0, 0);
  renderedPageCache.delete(page);
  renderedPageCache.set(page, snapshot);
  if (renderedPageCache.size > RENDERED_PAGE_CACHE_LIMIT) {
    const oldest = renderedPageCache.keys().next().value;
    if (oldest) renderedPageCache.delete(oldest);
  }
}

export default function PdfPage({
  page, scale, pageNumber,
  eager = false, onVisible, noMargin = false, inverted = false,
  bookmarks = [], clipTools, interactive = false, onRenderError,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [rendered, setRendered] = useState(eager);
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);
  // A render needs the page's data, which range loading fetches on demand. When that fetch
  // fails (502 while the server restarts, a dropped connection) the render rejects and the
  // canvas stays blank. Re-rendering the same page object does not help: PDF.js keeps the
  // failed range as requested and never asks again. The viewer recovers by reopening the
  // document, which hands this component a new page object (see PdfViewer recoverDocument).
  const onRenderErrorRef = useRef(onRenderError);
  onRenderErrorRef.current = onRenderError;

  useEffect(() => { if (eager) setRendered(true); }, [eager]);

  // IntersectionObserver (스크롤 모드)
  useEffect(() => {
    if (eager) return;
    const el = containerRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setRendered(true);
          onVisible?.(pageNumber);
          observer.disconnect();
        }
      },
      { rootMargin: '300px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [eager, pageNumber, onVisible]);

  // 캔버스 렌더링
  useEffect(() => {
    if (!rendered) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    renderTaskRef.current?.cancel();

    const viewportScale = toPdfJsViewportScale(scale);
    const viewport = page.getViewport({ scale: viewportScale });
    const dpr = window.devicePixelRatio || 1;

    canvas.width = Math.round(viewport.width * dpr);
    canvas.height = Math.round(viewport.height * dpr);

    const ctx = canvas.getContext('2d')!;
    const cached = renderedPageCache.get(page);
    if (cached && cached.width === canvas.width && cached.height === canvas.height) {
      ctx.drawImage(cached, 0, 0);
      canvas.dataset.renderSource = 'cache';
      renderedPageCache.delete(page);
      renderedPageCache.set(page, cached);
      return;
    }
    canvas.dataset.renderSource = 'pdf';
    canvas.dataset.renderState = 'rendering';
    ctx.scale(dpr, dpr);

    let disposed = false;
    const task = page.render({ canvasContext: ctx, canvas, viewport });
    renderTaskRef.current = task;
    void task.promise.then(() => {
      canvas.dataset.renderState = 'done';
      rememberRenderedPage(page, canvas);
    }).catch((error: unknown) => {
      if (disposed || (error instanceof Error && error.name === 'RenderingCancelledException')) return;
      canvas.dataset.renderState = 'error';
      onRenderErrorRef.current?.(page);
    });

    return () => {
      disposed = true;
      renderTaskRef.current?.cancel();
    };
  }, [page, scale, rendered]);

  const viewportScale = toPdfJsViewportScale(scale);
  const viewport = page.getViewport({ scale: viewportScale });
  const width = Math.round(viewport.width);
  const height = Math.round(viewport.height);

  return (
    <Box
      ref={containerRef}
      data-pdf-page
      data-page-number={pageNumber}
      sx={{
        position: 'relative',
        width,
        height,
        mx: 'auto',
        mb: noMargin ? 0 : 2,
        boxShadow: (theme) => theme.palette.mode === 'light' ? '0 3px 16px rgba(32,78,121,.18)' : '0 4px 20px rgba(0,0,0,.6)',
        bgcolor: inverted ? '#000' : '#fff',
        flexShrink: 0,
        transition: 'background-color 0.2s',
        overflow: 'visible',
      }}
    >
      {rendered ? (
        <canvas
          ref={canvasRef}
          style={{
            display: 'block',
            width: '100%',
            height: '100%',
          }}
        />
      ) : (
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width, height }}>
          <CircularProgress size={24} />
        </Box>
      )}
      {clipTools && bookmarks.filter((item) => !item.pageDeleted).map((item) => (
        <Box key={item.id} data-testid="legacy-bookmark-overlay" sx={{
          position: 'absolute', left: item.rect.x * viewportScale, top: item.rect.y * viewportScale,
          width: item.rect.width * viewportScale, height: item.rect.height * viewportScale, pointerEvents: 'none',
        }}>
          <BookmarkRegion item={item} tools={clipTools} interactive={interactive} pageElement={() => canvasRef.current}
            capture={async (rect, bounds) => {
              const source = canvasRef.current;
              if (!source) throw new Error('Page no longer available');
              const crop = document.createElement('canvas');
              const sx = source.width / bounds.width;
              const sy = source.height / bounds.height;
              crop.width = Math.max(1, Math.round(rect.width * sx));
              crop.height = Math.max(1, Math.round(rect.height * sy));
              crop.getContext('2d')!.drawImage(source, rect.x * sx, rect.y * sy, rect.width * sx, rect.height * sy,
                0, 0, crop.width, crop.height);
              return { pageIndex: item.pageIndex, imageBase64: crop.toDataURL('image/png').split(',')[1], imageMimeType: 'image/png',
                rect: { x: rect.x / viewportScale, y: rect.y / viewportScale, width: rect.width / viewportScale, height: rect.height / viewportScale } };
            }} />
        </Box>
      ))}
    </Box>
  );
}
