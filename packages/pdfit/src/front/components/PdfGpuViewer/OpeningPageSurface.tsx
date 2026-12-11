import { Box } from '@mui/material';
import type { PdfGpuColorAdjustmentState, PdfGpuViewerState } from '@pdfgpu/core';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import type { OpeningPageImage, ViewerOpeningModel } from '../../model/viewerOpening.js';
import { spreadRowPages } from '../../viewer/spreadPairing.js';
import { usePageSwipe } from '../usePageSwipe.js';
import { useNonPassiveWheel } from '../useNonPassiveWheel.js';
import { RSC } from './resource.js';

type Display = Pick<PdfGpuViewerState, 'fitMode' | 'scrollMode' | 'spreadPairing' | 'viewMode' | 'zoom'>;
type Size = { width: number; height: number };
const SPREAD_GAP = 20;
const PAGE_GAP = 16;
const CSS_PIXELS_PER_POINT = 96 / 72;

function intrinsicSize(image: OpeningPageImage): Size {
  return {
    width: Math.max(1, Math.round(image.widthPoints * CSS_PIXELS_PER_POINT)),
    height: Math.max(1, Math.round(image.heightPoints * CSS_PIXELS_PER_POINT)),
  };
}

export function OpeningPageSurface({ opening, image, display, colors, onZoom, stepZoom, previous, next }: {
  opening: ViewerOpeningModel;
  image: OpeningPageImage;
  display: Display;
  colors: PdfGpuColorAdjustmentState;
  onZoom: (zoom: number) => void;
  stepZoom: (direction: -1 | 1) => void;
  previous: () => void;
  next: () => void;
}) {
  const { t } = usePdfitI18n();
  const filterId = useId();
  const viewport = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const scrollFromUser = useRef<number | null>(null);
  const settledAt = useRef<number | null>(null);
  const continuous = display.scrollMode === 'continuous';
  const spread = display.viewMode === 'spread';
  const rowPages = (page: number) => spread ? spreadRowPages(page, image.pageCount, display.spreadPairing) : [page];
  const lead = rowPages(image.page)[0];
  const leads = continuous
    ? [...new Set([image.page, ...opening.prefetchedPages].map(page => rowPages(page)[0]))].sort((a, b) => a - b)
    : [lead];
  const rows = leads.map(page => {
    const pages = rowPages(page).map(number => ({ number, image: opening.getImage(number) }));
    if (spread && pages.length === 1) {
      const blank = { number: 0, image: undefined };
      if (page === 1 && display.spreadPairing === 'alone') pages.unshift(blank);
      else pages.push(blank);
    }
    const fallback = pages.find(page => page.image)?.image ?? image;
    const items = pages.map(page => ({ ...page, ...intrinsicSize(page.image ?? fallback) }));
    return { page, items, width: items.reduce((width, page) => width + page.width, spread ? SPREAD_GAP : 0),
      height: Math.max(...items.map(page => page.height)) };
  });
  const fitWidth = size ? size.width / Math.max(...rows.map(row => row.width)) : display.zoom;
  const fitHeight = size ? size.height / Math.max(...rows.map(row => row.height)) : display.zoom;
  const scale = display.fitMode === 'none' ? display.zoom :
    Math.min(5, Math.max(0.25, display.fitMode === 'width' ? fitWidth :
      display.fitMode === 'height' ? fitHeight : Math.min(fitWidth, fitHeight)));
  const swipe = usePageSwipe(viewport, !continuous, previous, next, display.fitMode === 'page' || display.fitMode === 'height');
  const leadKey = leads.join(',');
  const wheel = useNonPassiveWheel<HTMLDivElement>(event => {
    const target = viewport.current;
    if (!target || event.deltaY === 0) return;
    if (event.ctrlKey) {
      event.preventDefault();
      stepZoom(event.deltaY < 0 ? 1 : -1);
    } else if (!continuous && Math.abs(event.deltaY) >= 30 &&
        (event.deltaY < 0 ? target.scrollTop <= 1 : target.scrollTop + target.clientHeight >= target.scrollHeight - 1)) {
      event.preventDefault();
      if (event.deltaY < 0) previous();
      else next();
    }
  });
  const attachViewport = useCallback((element: HTMLDivElement | null) => {
    viewport.current = element;
    wheel(element);
  }, [wheel]);

  useLayoutEffect(() => {
    const target = viewport.current;
    if (!target) return;
    const measure = () => setSize({ width: target.clientWidth, height: target.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    measure();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    onZoom(scale);
  }, [onZoom, scale]);

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => opening.markImagePainted(image.page));
    return () => cancelAnimationFrame(frame);
  }, [opening, image.page]);

  useLayoutEffect(() => {
    const target = viewport.current;
    if (!target) return;
    if (scrollFromUser.current === lead) {
      scrollFromUser.current = null;
      return;
    }
    const row = target.querySelector<HTMLElement>(`[data-preview-row="${lead}"]`);
    if (row) target.scrollTop = row.offsetTop + (row.offsetHeight - target.clientHeight) / 2;
    settledAt.current = target.scrollTop;
  }, [continuous, lead, leadKey, scale, size]);

  useEffect(() => {
    const target = viewport.current;
    if (!continuous || !target) return;
    const handleScrollEnd = () => {
      if (settledAt.current === target.scrollTop) return;
      const center = target.scrollTop + target.clientHeight / 2;
      let closest: { node: HTMLElement; distance: number } | undefined;
      for (const row of target.querySelectorAll<HTMLElement>('[data-preview-row]')) {
        const distance = Math.max(row.offsetTop - center, center - row.offsetTop - row.offsetHeight, 0);
        if (!closest || distance < closest.distance) closest = { node: row, distance };
      }
      const nextLead = Number(closest?.node.dataset.previewRow);
      if (!closest || nextLead === lead) return;
      const page = Number(closest.node.querySelector('img[data-page]')?.getAttribute('data-page'));
      if (!opening.getImage(page)) return;
      scrollFromUser.current = nextLead;
      opening.navigate(page);
    };
    target.addEventListener('scrollend', handleScrollEnd);
    return () => target.removeEventListener('scrollend', handleScrollEnd);
  }, [continuous, lead, opening]);

  const adjusted = colors.invert || colors.brightness !== 0 || colors.contrast !== 1 || colors.saturation !== 1;
  const brighten = colors.brightness + (colors.invert ? 1 : 0);
  const invert = colors.invert ? -1 : 1;
  const contrastOffset = (1 - colors.contrast) / 2;
  return <Box ref={attachViewport} data-testid="pdf-startup-preview" data-preview-fit={display.fitMode} data-preview-scroll={display.scrollMode}
    tabIndex={0} onTouchStart={swipe.touchStart} onTouchEnd={swipe.touchEnd} onTouchCancel={swipe.touchCancel}
    sx={{ position: 'absolute', inset: 0, zIndex: 2, overflow: 'auto', scrollbarGutter: 'stable',
      overscrollBehavior: 'contain', userSelect: 'none' }}>
    {adjusted && <svg aria-hidden="true" width="0" height="0" style={{ position: 'absolute' }}>
      <filter id={filterId} colorInterpolationFilters="sRGB">
        <feComponentTransfer>
          <feFuncR type="linear" slope={invert} intercept={brighten} />
          <feFuncG type="linear" slope={invert} intercept={brighten} />
          <feFuncB type="linear" slope={invert} intercept={brighten} />
        </feComponentTransfer>
        <feComponentTransfer>
          <feFuncR type="linear" slope={colors.contrast} intercept={contrastOffset} />
          <feFuncG type="linear" slope={colors.contrast} intercept={contrastOffset} />
          <feFuncB type="linear" slope={colors.contrast} intercept={contrastOffset} />
        </feComponentTransfer>
        <feColorMatrix type="saturate" values={String(colors.saturation)} />
      </filter>
    </svg>}
    <Box sx={{ minHeight: '100%', minWidth: 'max-content', display: 'flex', flexDirection: 'column',
      justifyContent: 'center', gap: PAGE_GAP * scale + 'px' }}>
      {rows.map(row => <Box key={row.page} data-preview-row={row.page} data-preview-current-row={row.page === lead ? '' : undefined}
        sx={{ display: 'flex', alignItems: 'flex-start', mx: 'auto', gap: spread ? SPREAD_GAP * scale + 'px' : 0 }}>
        {row.items.map(page => {
          const dimensions = { width: page.width * scale, height: page.height * scale };
          return page.image ? <img key={page.number} data-page={page.number} alt={t(RSC.startupPreviewLabel)}
            src={page.image.imageUrl} draggable={false} style={{ display: 'block', ...dimensions,
              filter: adjusted ? `url("#${filterId}")` : undefined }} /> :
            <div key={page.number} aria-hidden="true" style={dimensions} />;
        })}
      </Box>)}
    </Box>
  </Box>;
}
