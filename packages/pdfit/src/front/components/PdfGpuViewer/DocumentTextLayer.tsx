import { memo, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Box, Button } from '@mui/material';
import type { PdfGpuViewerController } from '@pdfgpu/core';
import type { PageTextModel, SelectablePageText } from '../../viewer/text-selection/pageTextModel.js';
import { activePdfTextSelection, copyPdfText } from '../../viewer/text-selection/selectionDom.js';

import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { RSC } from './resource.js';
import { useTouchTextSelection } from './useTouchTextSelection.js';

const FONT_FAMILY = 'sans-serif';

const TextPage = memo(function TextPage({ pageIndex, page }: { pageIndex: number; page: SelectablePageText }) {
  const scales = useMemo(() => {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return [];
    return page.runs.map((run) => {
      ctx.font = `${run.height}px ${FONT_FAMILY}`;
      const measured = ctx.measureText(run.text).width;
      return measured > 0 ? run.width / measured : 1;
    });
  }, [page]);

  return <div
    data-testid="pdf-selectable-page"
    data-page-index={pageIndex}
    data-text-source={page.source}
    style={{ position: 'absolute', left: 0, top: 0, width: page.width, height: page.height, overflow: 'clip', transformOrigin: '0 0' }}
  >
    {page.runs.map((run, index) => <span
      key={index}
      data-pdf-text-run=""
      data-before={index === 0 ? '\n\n' : run.before}
      dir={run.direction === 'rtl' ? 'rtl' : 'ltr'}
      style={{ position: 'absolute', left: run.x, top: run.y, fontSize: run.height, fontFamily: FONT_FAMILY, lineHeight: 1,
        transformOrigin: '0 0', transform: `rotate(${run.angle ?? 0}rad) scaleX(${scales[index] ?? 1})` }}
    >{run.text}</span>)}
  </div>;
});

type Props = {
  controller: PdfGpuViewerController;
  viewport: HTMLDivElement;
  model: PageTextModel;
  enabled: boolean;
  visiblePages: readonly number[];
  activePageIndex: number;
};

export const DocumentTextLayer = memo(function DocumentTextLayer({ controller, viewport, model, enabled, visiblePages, activePageIndex }: Props) {
  const { t } = usePdfitI18n();
  const rootRef = useRef<HTMLDivElement>(null);
  const host = useMemo(() => document.createElement('div'), [viewport]);
  const { showCopy, copy } = useTouchTextSelection(rootRef, viewport, enabled);
  // PDFGPU projects pages in viewport coordinates. Pin the layer like its canvas,
  // without adding a second page of height to the scrollable content.
  useLayoutEffect(() => {
    if (!enabled) return;
    Object.assign(host.style, { position: 'sticky', top: '0', left: '0', height: '100%', zIndex: '3', pointerEvents: 'none' });
    viewport.prepend(host);
    const { overflowX, touchAction } = viewport.style;
    // The core hides horizontal overflow. Allow native panning when zoomed
    // and honor the enclosing surface's page-swipe policy on fitted pages.
    viewport.style.overflowX = 'auto';
    viewport.style.touchAction = 'inherit';
    return () => {
      host.remove();
      viewport.style.overflowX = overflowX;
      viewport.style.touchAction = touchAction;
    };
  }, [viewport, host, enabled]);

  const pageKey = enabled ? visiblePages.join(',') : '';
  const pageIndices = useMemo(() => pageKey ? pageKey.split(',').map(Number) : [], [pageKey]);
  const version = useSyncExternalStore(model.subscribe, model.getVersion, model.getVersion);

  useEffect(() => {
    const otherPages = pageIndices.filter((index) => index !== activePageIndex);
    model.show(pageIndices.includes(activePageIndex) ? [activePageIndex, ...otherPages] : otherPages);
  }, [model, activePageIndex, pageIndices]);

  useEffect(() => () => model.show([]), [model]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return;
    const pages = root.querySelectorAll<HTMLElement>('[data-page-index]');
    const project = () => {
      const margin = -viewport.clientHeight + 'px';
      if (host.style.marginBottom !== margin) host.style.marginBottom = margin;
      for (const page of pages) {
        const transform = controller.getPageTransform(Number(page.dataset.pageIndex));
        if (!transform) {
          page.style.visibility = 'hidden';
          continue;
        }
        const { a, b, c, d, e, f } = transform;
        page.style.visibility = '';
        page.style.transform = `matrix(${a},${b},${c},${d},${e},${f})`;
      }
    };
    project();
    return controller.subscribeViewport(project);
  }, [controller, viewport, host, enabled, pageIndices, version]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return;
    const copy = (event: ClipboardEvent) => copyPdfText(event, root);
    document.addEventListener('copy', copy);
    return () => {
      document.removeEventListener('copy', copy);
      const active = activePdfTextSelection();
      if (active?.layer === root) active.selection.removeAllRanges();
    };
  }, [controller, viewport, enabled]);

  if (!enabled) return null;
  return createPortal(<Box ref={rootRef} data-pdf-document-text="" sx={{
    position: 'absolute', inset: 0, overflow: 'clip', pointerEvents: 'none',
    '&[data-touch-pending] [data-pdf-text-run]': {
      userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none',
    },
    '& [data-pdf-text-run]': { whiteSpace: 'pre', color: 'transparent', pointerEvents: 'auto', cursor: 'text',
      userSelect: 'text', WebkitUserSelect: 'text',
      '&::selection': { color: 'transparent', backgroundColor: 'rgba(64,132,255,0.45)' },
    },
  }}>
    {pageIndices.map((pageIndex) => {
      const page = model.getPage(pageIndex);
      return page?.runs.length ? <TextPage key={pageIndex} pageIndex={pageIndex} page={page} /> : null;
    })}
    {showCopy && <Button size="small" variant="contained" onMouseDown={(event) => event.preventDefault()}
      onClick={() => void copy()} sx={{ position: 'absolute', bottom: 12, insetInlineEnd: 18, pointerEvents: 'auto' }}>
      {t(RSC.copySelectedText)}
    </Button>}
  </Box>, host);
});
