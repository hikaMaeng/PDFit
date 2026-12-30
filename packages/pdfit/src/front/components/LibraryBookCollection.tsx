import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Box, List, useMediaQuery, useTheme } from '@mui/material';

const LIST_CHUNK_SIZE = 16;
const COVER_CHUNK_ROWS = 4;
const COVER_MIN_WIDTH = 180;
const MOBILE_COVER_MIN_WIDTH = 128;
const WINDOWING_THRESHOLD = 48;

type WatchChunk = (element: HTMLElement, update: (visible: boolean) => void) => () => void;

const BookChunk = memo(function BookChunk({ index, view, virtual, pinned, estimatedHeight, gap, coverWidth, watch, onFocus, onBlur, children }: {
  index: number;
  view: 'list' | 'covers';
  virtual: boolean;
  pinned: boolean;
  estimatedHeight: number;
  gap: number;
  coverWidth: number;
  watch: WatchChunk;
  onFocus: (index: number) => void;
  onBlur: (index: number) => void;
  children: () => ReactNode;
}) {
  const element = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(index === 0);
  const measuredHeight = useRef(0);
  const show = !virtual || visible || pinned;
  // Focus and drag can change pinning without changing the visible books.
  const rows = useMemo(() => show ? children() : null, [show, children]);

  useLayoutEffect(() => {
    const node = element.current;
    if (virtual && node) return watch(node, setVisible);
  }, [virtual, watch]);

  useLayoutEffect(() => {
    const node = content.current;
    if (!show || !node) return;
    const measure = () => { measuredHeight.current = node.getBoundingClientRect().height; };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [show]);

  return <div ref={element} role="presentation" data-library-chunk={index}
    onFocusCapture={virtual ? () => onFocus(index) : undefined} onBlurCapture={!virtual ? undefined : (event) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) onBlur(index);
    }}>
    {show ? view === 'list'
      ? <List ref={content as React.Ref<HTMLUListElement>} role="presentation" disablePadding>{rows}</List>
      : <Box ref={content} role="presentation" sx={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${coverWidth}px), 1fr))`, gap: `${gap}px` }}>{rows}</Box>
      : <div aria-hidden style={{ height: measuredHeight.current || estimatedHeight }} />}
  </div>;
});

export function libraryRowKeys<T>(items: T[], identityOf: (item: T) => string): string[] {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const identity = identityOf(item);
    const occurrence = counts.get(identity) ?? 0;
    counts.set(identity, occurrence + 1);
    return `${identity}\u0000${occurrence}`;
  });
}

export default function LibraryBookCollection<T>({ view, listTestId, resetKey, items, renderItem }: {
  view: 'list' | 'covers';
  listTestId?: string;
  resetKey: string;
  items: T[];
  renderItem: (item: T, index: number) => ReactNode;
}) {
  const theme = useTheme();
  const coverWidth = useMediaQuery(theme.breakpoints.down('sm')) ? MOBILE_COVER_MIN_WIDTH : COVER_MIN_WIDTH;
  const gap = Number.parseFloat(theme.spacing(2));
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [focusedChunk, setFocusedChunk] = useState<number | null>(null);
  const clearFocus = useCallback((index: number) => setFocusedChunk(current => current === index ? null : current), []);
  const [dragChunks, setDragChunks] = useState<ReadonlySet<number> | null>(null);
  const observerRef = useRef<IntersectionObserver>();
  const watched = useRef(new Map<HTMLElement, (visible: boolean) => void>());
  const inRange = useRef(new Set<number>([0]));
  const virtual = items.length > WINDOWING_THRESHOLD;

  const watch = useCallback<WatchChunk>((element, update) => {
    watched.current.set(element, update);
    observerRef.current?.observe(element);
    return () => {
      observerRef.current?.unobserve(element);
      watched.current.delete(element);
      inRange.current.delete(Number(element.dataset.libraryChunk));
    };
  }, []);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !virtual) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    return () => resize.disconnect();
  }, [virtual]);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !virtual) return;
    inRange.current.add(0);
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        const update = watched.current.get(node);
        if (!update) continue;
        const index = Number(node.dataset.libraryChunk);
        if (entry.isIntersecting) inRange.current.add(index);
        else inRange.current.delete(index);
        update(entry.isIntersecting);
      }
    }, { root: element.closest('main'), rootMargin: '440px 0px' });
    observerRef.current = observer;
    for (const node of watched.current.keys()) observer.observe(node);
    // The touch grip emits dragstart on window. Its source is in the current window.
    const startDrag = () => setDragChunks(new Set(inRange.current));
    const finishDrag = () => setDragChunks(null);
    window.addEventListener('dragstart', startDrag);
    window.addEventListener('dragend', finishDrag);
    return () => {
      observer.disconnect();
      observerRef.current = undefined;
      window.removeEventListener('dragstart', startDrag);
      window.removeEventListener('dragend', finishDrag);
    };
  }, [resetKey, virtual]);

  const innerWidth = Math.max(0, width - gap);
  const columns = view === 'covers' ? Math.max(1, Math.floor((innerWidth + gap) / (coverWidth + gap))) : 1;
  const chunkSize = virtual ? (view === 'list' ? LIST_CHUNK_SIZE : columns * COVER_CHUNK_ROWS) : Math.max(1, items.length);
  const coverHeight = (Math.max(0, innerWidth + gap) / columns - gap) * 4 / 3 + 36;
  const singleHeight = view === 'list' ? 82 : Math.max(coverWidth, coverHeight);
  const count = virtual && view === 'covers' && width === 0 ? 0 : Math.ceil(items.length / chunkSize);
  const chunks = useMemo(() => Array.from({ length: count }, (_, index) => {
    const start = index * chunkSize;
    return () => items.slice(start, start + chunkSize).map((item, offset) => renderItem(item, start + offset));
  }), [count, items, chunkSize, renderItem]);

  return <Box ref={root} role="list" data-library-total={items.length} data-testid={view === 'list' ? listTestId : 'pdf-cover-grid'}
    sx={view === 'covers' ? { px: 1, py: 1.5, display: 'grid', gap: `${gap}px` } : undefined}>
    {chunks.map((renderRows, index) => {
      const start = index * chunkSize;
      const end = Math.min(items.length, start + chunkSize);
      const rows = Math.ceil((end - start) / columns);
      return <BookChunk key={`${resetKey}\u0000${view}\u0000${virtual ? chunkSize : "all"}\u0000${index}`} index={index} view={view} virtual={virtual}
        pinned={dragChunks?.has(index) === true || (focusedChunk !== null && Math.abs(focusedChunk - index) <= 1)}
        gap={gap} coverWidth={coverWidth} estimatedHeight={rows * singleHeight + (view === 'covers' ? (rows - 1) * gap : 0)}
        watch={watch} onFocus={setFocusedChunk} onBlur={clearFocus}>
        {renderRows}
      </BookChunk>;
    })}
  </Box>;
}
