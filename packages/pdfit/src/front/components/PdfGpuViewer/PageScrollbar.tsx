import { Box } from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import { amber, blue, cyan, deepOrange, pink, teal } from '@mui/material/colors';
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react';
import type { CommentBook } from '../../../common/protocol/book-comments/index.js';
import type { OcrScanBook } from '../../api/ocr.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { BookCommentPages, emptyBookCommentPages } from '../../model/bookCommentPages.js';
import { getOcrScanModel } from '../../model/ocrScanModel.js';
import { pageStatusKeys, scanPageColor, scanPageStatuses } from '../ViewerToolbar/scanPageAppearance.js';
import { pageScrollbarStatus } from './pageScrollbarStatus.js';
import { favoriteInk } from '../../../common/protocol/favoritePages.js';
import { useFavoritePages } from '../page-favorites/index.js';
import { RSC as Favorite } from '../page-favorites/resource.js';
import { RSC } from './resource.js';

export const PAGE_SCROLLBAR_WIDTH = 8;
// See docs/usage.md#page-scrollbar.
const THUMB_HEIGHT = 12;
const emptySubscribe = () => () => {};
const emptyStatus = () => null;

type PageRecord = { pageIndex: number };
type LaneValue = 'clip' | 'comment' | 'annotation' | NonNullable<ReturnType<typeof pageScrollbarStatus>>;
type PageRun<T> = { value: T; start: number; end: number };

function runs<T extends LaneValue>(pageCount: number, valueAtPage: (page: number) => T | undefined) {
  const result: PageRun<T>[] = [];
  for (let page = 1; page <= pageCount; page += 1) {
    const value = valueAtPage(page);
    if (value === undefined) continue;
    const previous = result.at(-1);
    if (previous?.value === value && previous.end === page - 1) previous.end = page;
    else result.push({ value, start: page, end: page });
  }
  return result;
}

function pageCenter(page: number, pageCount: number) {
  return `${(page - 0.5) / pageCount * 100}%`;
}

function boundedCenter(page: number, pageCount: number, halfHeight: number) {
  return `clamp(${halfHeight}px, ${pageCenter(page, pageCount)}, calc(100% - ${halfHeight}px))`;
}

function pageAtPointer({ clientY, currentTarget }: PointerEvent<HTMLDivElement>, pageCount: number) {
  const { top, height } = currentTarget.getBoundingClientRect();
  return Math.max(1, Math.min(pageCount, 1 + Math.floor((clientY - top) / height * pageCount)));
}

const PageLane = memo(function PageLane({ name, segments, pageCount }: {
  name: 'clip' | 'comment' | 'annotation' | 'scan';
  segments: readonly PageRun<LaneValue>[];
  pageCount: number;
}) {
  const theme = useTheme();
  const dark = theme.palette.mode === 'dark';
  const color = (value: LaneValue) => {
    if (value === 'clip') return dark ? amber[400] : amber[800];
    if (value === 'comment') return dark ? teal[300] : teal[700];
    if (value === 'annotation') return dark ? blue[300] : blue[700];
    if (value === 'script') return dark ? pink[200] : pink[600];
    if (value === 'partial') return dark ? deepOrange[300] : deepOrange[700];
    if (value === 'audio') return dark ? cyan[300] : cyan[800];
    return scanPageColor(value, theme);
  };
  return <Box data-scrollbar-lane={name} sx={{ position: 'relative', minWidth: 0, height: '100%' }}>
    {segments.map(({ start, end, value }) => <span key={start} data-status={value} data-first-page={start} data-last-page={end}
      style={{ position: 'absolute', insetInline: 0, top: `${(start - 1) / pageCount * 100}%`,
        height: `${(end - start + 1) / pageCount * 100}%`, minHeight: '1px', backgroundColor: color(value) }} />)}
  </Box>;
});

export const PageScrollbar = memo(function PageScrollbar({ viewportId, currentPage, pageCount, pageStep, onPage,
  bookmarks, annotations, commentBook, revision, scanBook }: {
  viewportId: string;
  currentPage: number;
  pageCount: number;
  pageStep: number;
  onPage: (page: number) => void;
  bookmarks: readonly PageRecord[];
  annotations: readonly PageRecord[];
  commentBook?: CommentBook;
  revision?: string;
  scanBook?: OcrScanBook;
}) {
  const favorites = useFavoritePages();
  const { t, language } = usePdfitI18n();
  const theme = useTheme();
  const number = useMemo(() => new Intl.NumberFormat(language, { useGrouping: false }), [language]);
  const commentModel = useMemo(() => commentBook ? new BookCommentPages(commentBook) : emptyBookCommentPages,
    [commentBook, revision]);
  const commentPages = useSyncExternalStore(commentModel.subscribe, commentModel.getSnapshot, commentModel.getSnapshot);
  const clipPages = useMemo(() => new Set(bookmarks.map(({ pageIndex }) => pageIndex + 1)), [bookmarks]);
  const annotationPages = useMemo(() => new Set(annotations.map(({ pageIndex }) => pageIndex + 1)), [annotations]);

  const scan = scanBook && getOcrScanModel(scanBook.folder, scanBook.filename, scanBook.revision);
  const markers = useSyncExternalStore(scan?.subscribe ?? emptySubscribe, scan?.getPageStatus ?? emptyStatus, emptyStatus);
  useEffect(() => scan?.watchPages(), [scan]);
  const statusAt = useMemo(() => {
    const scanStatus = scanPageStatuses(markers?.pages ?? null, markers?.job ?? null);
    return (page: number) => pageScrollbarStatus(scanStatus(page), markers?.speech?.get(page - 1));
  }, [markers]);
  const scanRuns = useMemo(() => runs(pageCount, statusAt), [pageCount, statusAt]);
  const clipRuns = useMemo(() => runs(pageCount, (page) => clipPages.has(page) ? 'clip' : undefined), [pageCount, clipPages]);
  const commentRuns = useMemo(() => runs(pageCount, (page) => commentPages.has(page) ? 'comment' : undefined), [pageCount, commentPages]);
  const annotationRuns = useMemo(() => runs(pageCount, (page) => annotationPages.has(page) ? 'annotation' : undefined), [pageCount, annotationPages]);

  const [hoverPage, setHoverPage] = useState<number | null>(null);
  const [dragPage, setDragPage] = useState<number | null>(null);
  const activePointer = useRef<number | null>(null);
  const lastWanted = useRef<number | null>(null);
  const disabled = pageCount < 2;
  const previewPage = dragPage ?? hoverPage;

  function describeStatus(page: number) {
    const status = statusAt(page);
    if (status !== 'script' && status !== 'partial' && status !== 'audio') return status && t(pageStatusKeys[status]);
    const progress = markers?.speech?.get(page - 1);
    if (!progress) return;
    const count = t(status === 'audio' ? RSC.scrollbarAudioReady : RSC.scrollbarAudio,
      { ready: number.format(progress.ready), total: number.format(progress.total) });
    return status === 'script' ? [t(RSC.scrollbarScript), count].join(' · ') : count;
  }

  function describe(page: number) {
    return [t(RSC.scrollbarPage, { page: number.format(page), total: number.format(pageCount) }),
      favorites?.pages.includes(page) && t(Favorite.PAGE_LABEL),
      clipPages.has(page) && t(RSC.clips), commentPages.has(page) && t(RSC.scrollbarComments),
      annotationPages.has(page) && t(RSC.scrollbarAnnotations), describeStatus(page)]
      .filter(Boolean).join(' · ');
  }

  function dragTo(page: number) {
    if (lastWanted.current === page) return;
    lastWanted.current = page;
    setDragPage(page);
    if (!disabled) onPage(page);
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (activePointer.current !== event.pointerId) return;
    activePointer.current = null;
    lastWanted.current = null;
    setDragPage(null);
  }

  return <Box role="scrollbar" aria-label={t(RSC.scrollbar)} aria-controls={viewportId} aria-orientation="vertical"
    aria-valuemin={1} aria-valuemax={pageCount} aria-valuenow={currentPage} aria-valuetext={describe(currentPage)}
    aria-disabled={disabled || undefined} tabIndex={disabled ? -1 : 0}
    data-expanded={previewPage !== null || undefined} data-dragging={dragPage !== null || undefined}
    onPointerEnter={(event) => { if (event.pointerType === 'mouse') setHoverPage(pageAtPointer(event, pageCount)); }}
    onPointerLeave={() => setHoverPage(null)}
    onPointerDown={(event) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      if (event.pointerType === 'mouse' && !disabled) event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      activePointer.current = event.pointerId;
      dragTo(pageAtPointer(event, pageCount));
    }}
    onPointerMove={(event) => {
      const page = pageAtPointer(event, pageCount);
      if (event.pointerType === 'mouse') setHoverPage(page);
      if (activePointer.current === event.pointerId) dragTo(page);
    }}
    onPointerUp={(event) => {
      if (activePointer.current === event.pointerId) dragTo(pageAtPointer(event, pageCount));
      finish(event);
    }}
    onPointerCancel={finish} onLostPointerCapture={finish}
    onKeyDown={(event) => {
      if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
      let page: number;
      switch (event.key) {
        case 'ArrowDown': case 'PageDown': page = currentPage + pageStep; break;
        case 'ArrowUp': case 'PageUp': page = currentPage - pageStep; break;
        case 'Home': page = 1; break;
        case 'End': page = pageCount; break;
        default: return;
      }
      event.preventDefault();
      onPage(Math.max(1, Math.min(pageCount, page)));
    }}
    sx={{
      position: 'absolute', inset: '0 0 0 auto', zIndex: 6, width: PAGE_SCROLLBAR_WIDTH, outline: 0,
      touchAction: 'none', userSelect: 'none', cursor: disabled ? 'default' : 'pointer',
      '@media (any-pointer: coarse)': { width: 24 },
      '&[data-expanded], &:focus-visible': { width: 24 },
      '&[data-dragging]': { cursor: 'grabbing' },
      '&[data-expanded] [data-page-scrollbar-track], &:focus-visible [data-page-scrollbar-track]': { width: '100%' },
      '&:focus-visible [data-page-scrollbar-track]': { boxShadow: `inset 0 0 0 1px ${theme.palette.primary.main}` },
    }}>
    <Box data-page-scrollbar-track="" aria-hidden="true" sx={{
      position: 'absolute', top: 0, bottom: 0, right: 0, width: PAGE_SCROLLBAR_WIDTH, pointerEvents: 'none',
      bgcolor: alpha(theme.palette.background.paper, 0.94), overflow: 'hidden', direction: 'ltr',
      display: 'grid', gridTemplateColumns: scanBook ? 'repeat(3, 1fr) 2px' : 'repeat(3, 1fr)',
      transition: 'width 120ms ease-out', '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
    }}>
      <PageLane name="clip" segments={clipRuns} pageCount={pageCount} />
      <PageLane name="comment" segments={commentRuns} pageCount={pageCount} />
      <PageLane name="annotation" segments={annotationRuns} pageCount={pageCount} />
      {scanBook && <PageLane name="scan" segments={scanRuns} pageCount={pageCount} />}
      {favorites?.pages.map(page => page <= pageCount && <span key={page} data-favorite-page={page}
        style={{ position: 'absolute', left: 0, right: 0, top: boundedCenter(page, pageCount, 1),
          height: 2, transform: 'translateY(-50%)', backgroundColor: favoriteInk(favorites.colors[page]) }} />)}
      <Box data-page-scrollbar-thumb="" sx={{ position: 'absolute', left: 0, right: scanBook ? '2px' : 0,
        top: boundedCenter(currentPage, pageCount, THUMB_HEIGHT / 2), height: `${THUMB_HEIGHT}px`,
        transform: 'translateY(-50%)', border: `1px solid ${alpha(theme.palette.text.primary, 0.82)}`,
        borderRadius: 1, bgcolor: alpha(theme.palette.text.primary, 0.18) }} />
    </Box>
    {previewPage !== null && <Box aria-hidden="true" sx={{ position: 'absolute', right: 'calc(100% + 6px)',
      top: boundedCenter(previewPage, pageCount, 24), transform: 'translateY(-50%)', maxWidth: 'min(260px, 60vw)',
      width: 'max-content', pointerEvents: 'none', bgcolor: 'background.paper', color: 'text.primary',
      border: '1px solid', borderColor: 'divider', borderRadius: 1, px: 1, py: 0.5, typography: 'caption', boxShadow: 2 }}>
      {describe(previewPage)}
    </Box>}
  </Box>;
});
