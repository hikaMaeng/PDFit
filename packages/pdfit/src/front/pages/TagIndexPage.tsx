import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Alert, Box, Chip, CircularProgress, Typography } from '@mui/material';
import TagGlyph from '../components/TagGlyph.js';
import LabelOutlinedIcon from '@mui/icons-material/LabelOutlined';
import ViewQuiltOutlinedIcon from '@mui/icons-material/ViewQuiltOutlined';
import { tagsApi, type TagIndexEntry } from '../api/tags';
import { usePdfitI18n } from '../i18n/usePdfitI18n';
import { openViewer, viewerUrl } from '../viewer/openViewer';
import { freeDriveViewerHref, type FreeDriveBookReference } from '../../common/protocol/free-drive/index.js';
import { accountScopedResourceUrl } from '../model/browserAccount.js';
import { selectTagIndex, tagIndexFolderId } from '../model/tagIndex.js';
import { tagFoldersModel } from '../model/tagFoldersModel.js';
import { RSC } from './resource.js';
import { sameSnapshot } from '../model/sameSnapshot.js';

/** 카드 안에서 보여 줄 책 제목은 파일명에서 `.pdf`를 뺀 값이다(검색 기능의 "제목"과 같은 규칙). */
const bookTitle = (filename: string) => filename.replace(/\.pdf$/i, '');

interface IndexCard extends Omit<TagIndexEntry, 'books'> {
  books: Array<{ folder: string; filename: string; driveFileId?: string; freeDrive?: FreeDriveBookReference; title: string }>;
}

/** 카드 사이 간격(px)과 한 단의 최소 너비(px). 단 수는 화면 너비로 정한다. */
const CARD_GAP = 16;
const MIN_COLUMN_WIDTH = 250;

interface MasonryLayout {
  positions: Array<{ left: number; top: number }>;
  height: number;
}

const sameLayout = (left: MasonryLayout, right: MasonryLayout) => left.height === right.height
  && left.positions.length === right.positions.length
  && left.positions.every((position, index) => position.left === right.positions[index].left && position.top === right.positions[index].top);

/**
 * `/tag-index` — 모든 태그를 카드 한 장씩으로 놓고, 카드 안에 그 태그가 붙은 책 제목을 작은 글씨로 나열한다.
 * 태그마다 책 수가 제각각이므로 핀터레스트처럼 쌓는다: 카드를 순서대로 왼쪽에서 오른쪽으로 한 줄 놓고,
 * 그다음 카드부터는 그때 가장 낮은(바닥이 가장 위인) 단 아래에 놓는다(같으면 왼쪽 단). 카드 높이는
 * 실제로 재서 위치를 정하므로(`position: absolute`) DOM 순서는 태그 순서 그대로다.
 * 같은 책이 여러 태그를 가지면 그 태그들의 카드마다 나온다.
 */
export default function TagIndexPage() {
  const { t, ui } = usePdfitI18n();
  const folderId = tagIndexFolderId(useLocation().search);
  const folderVersion = () => folderId === null ? 0 : tagFoldersModel.getVersion();
  useSyncExternalStore(tagFoldersModel.subscribe, folderVersion, folderVersion);
  const folders = tagFoldersModel.list();
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { page.current?.closest('main')?.scrollTo(0, 0); }, [folderId]);
  const [entries, setEntries] = useState<TagIndexEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let pending = false;
    let request = 0;
    const refresh = () => {
      if (pending) return;
      pending = true;
      const version = ++request;
      queueMicrotask(() => {
        pending = false;
        if (!active) return;
        void tagsApi.listIndex().then((next) => {
          if (!active || version !== request) return;
          setEntries((current) => {
            if (sameSnapshot(current, next)) return current;
            const byName = new Map(current?.map((entry) => [entry.name, entry]));
            return next.map((entry) => {
              const previous = byName.get(entry.name);
              return previous && sameSnapshot(previous, entry) ? previous : entry;
            });
          });
          setError(null);
        }).catch((caught) => {
          if (active && version === request) setError(caught instanceof Error ? caught.message : ui('로드 실패'));
        });
      });
    };
    refresh();
    window.addEventListener('tags-changed', refresh);
    window.addEventListener('folders-changed', refresh);
    return () => {
      active = false;
      window.removeEventListener('tags-changed', refresh);
      window.removeEventListener('folders-changed', refresh);
    };
  }, [ui]);

  const projected = useRef(new WeakMap<TagIndexEntry, IndexCard>());
  const { folder, visible, linkTotal } = useMemo(() => selectTagIndex(entries ?? [], folders, folderId),
    [entries, folders, folderId]);
  const pending = folderId !== null && tagFoldersModel.isPending();
  const unavailable = folderId !== null && !pending && !folder;
  const cards = useMemo(() => visible
    .map((entry) => {
      const previous = projected.current.get(entry);
      if (previous) return previous;
      const card = {
        ...entry,
        books: entry.books.map((book) => ({ ...book, title: bookTitle(book.filename) }))
          .sort((left, right) => left.title.localeCompare(right.title, 'ko', { numeric: true }) || left.folder.localeCompare(right.folder, 'ko')),
      };
      projected.current.set(entry, card);
      return card;
    })
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)), [visible]);

  // ── 핀터레스트 배치: 단 너비는 컨테이너 너비로, 위치는 잰 카드 높이로 정한다 ──
  const gridRef = useRef<HTMLUListElement | null>(null);
  const elements = useRef(new Map<string, HTMLLIElement>());
  const heights = useRef(new Map<string, number>());
  const cardObserver = useRef<ResizeObserver>();
  const previousWidth = useRef(0);
  const [gridWidth, setGridWidth] = useState(0);
  const [layout, setLayout] = useState<MasonryLayout>({ positions: [], height: 0 });
  const columns = Math.max(1, Math.floor((gridWidth + CARD_GAP) / (MIN_COLUMN_WIDTH + CARD_GAP)));
  const columnWidth = gridWidth > 0 ? (gridWidth - CARD_GAP * (columns - 1)) / columns : 0;

  const place = useCallback(() => {
    if (columnWidth <= 0 || cards.some((card) => !heights.current.has(card.name))) return;
    const bottoms = new Array<number>(columns).fill(0);
    const positions = cards.map((card) => {
      let target = 0;
      for (let column = 1; column < columns; column += 1) if (bottoms[column] < bottoms[target]) target = column;
      const top = bottoms[target];
      bottoms[target] = top + (heights.current.get(card.name) ?? 0) + CARD_GAP;
      return { left: target * (columnWidth + CARD_GAP), top };
    });
    const next = { positions, height: Math.max(0, Math.max(...bottoms) - CARD_GAP) };
    setLayout((current) => (sameLayout(current, next) ? current : next));
  }, [cards, columns, columnWidth]);

  const gridMounted = cards.length > 0;
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return undefined;
    setGridWidth(grid.clientWidth);
    const observer = new ResizeObserver(() => setGridWidth(grid.clientWidth));
    observer.observe(grid);
    return () => observer.disconnect();
  }, [gridMounted]);

  const committedPlace = useRef(place);
  useLayoutEffect(() => { committedPlace.current = place; }, [place]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const element = entry.target as HTMLLIElement;
        const name = element.dataset.tag;
        if (name && elements.current.get(name) === element) {
          heights.current.set(name, entry.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight);
        }
      }
      committedPlace.current();
    });
    cardObserver.current = observer;
    for (const element of elements.current.values()) observer.observe(element);
    return () => { observer.disconnect(); cardObserver.current = undefined; };
  }, []);

  const observeCard = useCallback((name: string, element: HTMLLIElement | null) => {
    const previous = elements.current.get(name);
    if (previous) cardObserver.current?.unobserve(previous);
    if (element) {
      elements.current.set(name, element);
      cardObserver.current?.observe(element);
    } else {
      elements.current.delete(name);
      heights.current.delete(name);
    }
  }, []);

  useLayoutEffect(() => {
    if (columnWidth <= 0) return;
    if (previousWidth.current !== columnWidth) {
      previousWidth.current = columnWidth;
      // A width change can rewrap every title. Local height changes arrive by observer.
      for (const [name, element] of elements.current) heights.current.set(name, element.offsetHeight);
    }
    place();
  }, [columnWidth, place]);

  const layoutReady = columnWidth > 0 && layout.positions.length === cards.length;

  return (
    <Box ref={page} data-testid="tag-index-page" sx={{ py: 0.5 }}>
      <Box sx={{ px: 1, mb: 1.5, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
        <ViewQuiltOutlinedIcon aria-hidden sx={{ fontSize: 30, color: 'primary.main' }} />
        <Typography component="h1" variant="h5" fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>
          {folder && <bdi translate="no">{folder.name} · </bdi>}{t('tagIndex')}
        </Typography>
        {entries && (folder || cards.length > 0) && (
          <Chip
            data-testid="tag-index-summary"
            label={t('tagIndexSummary', { tags: cards.length, links: linkTotal })}
            size="small"
            color="primary"
            variant="outlined"
            sx={{ borderRadius: '4px', fontWeight: 600, maxWidth: '100%' }}
          />
        )}
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}

      {unavailable ? (
        <Alert severity="warning">{t(RSC.TAG_INDEX_FOLDER_UNAVAILABLE)}</Alert>
      ) : (!entries || pending) && !error ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 8 }}><CircularProgress /></Box>
      ) : entries && cards.length === 0 ? (
        <Box data-testid="tag-index-empty" sx={{ py: 8, textAlign: 'center' }}>
          <LabelOutlinedIcon aria-hidden sx={{ fontSize: 44, color: 'text.disabled', mb: 1 }} />
          <Typography color="text.secondary">{t(folder?.tags.length === 0 ? 'noTags' : 'tagIndexEmpty')}</Typography>
        </Box>
      ) : (
        <Box sx={{ px: 1 }}>
        <Box
          component="ul"
          ref={gridRef}
          data-testid="tag-index-grid"
          aria-label={folder?.name ?? t('tagIndex')}
          // 첫 배치가 끝나기 전에는 카드가 겹쳐 보이지 않도록 숨긴다(보이지 않아도 높이는 잴 수 있다).
          sx={{ listStyle: 'none', m: 0, p: 0, position: 'relative', height: layout.height, visibility: layoutReady ? 'visible' : 'hidden' }}
        >
          {cards.map((card, index) => <TagIndexCard key={card.name} card={card} columnWidth={columnWidth}
            left={layout.positions[index]?.left ?? 0} top={layout.positions[index]?.top ?? 0} observeCard={observeCard} />)}
        </Box>
        </Box>
      )}
    </Box>
  );
}


const TagIndexCard = memo(function TagIndexCard({ card, columnWidth, left, top, observeCard }: {
  card: IndexCard;
  columnWidth: number;
  left: number;
  top: number;
  observeCard: (name: string, element: HTMLLIElement | null) => void;
}) {
  const { t } = usePdfitI18n();
  const attach = useCallback((element: HTMLLIElement | null) => observeCard(card.name, element), [card.name, observeCard]);
  return <Box
    component="li"
    ref={attach}
    data-testid="tag-index-card"
    data-tag={card.name}
    sx={{
      position: 'absolute',
      boxSizing: 'border-box',
      width: columnWidth,
      left,
      top,
      border: '1px solid',
      borderColor: 'divider',
      borderTop: `3px solid ${card.color}`,
      borderRadius: 1,
      bgcolor: 'background.paper',
      overflow: 'hidden',
    }}
  >
    <Box
      component={Link}
      to={`/tag/${encodeURIComponent(card.name)}`}
      data-testid="tag-index-card-title"
      aria-label={t('tagIndexTagBooks', { name: card.name })}
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 0.75,
        px: 1.25,
        py: 1,
        color: 'text.primary',
        textDecoration: 'none',
        borderBottom: '1px solid',
        borderColor: 'divider',
        '&:hover': { bgcolor: 'action.hover' },
        '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
      }}
    >
      <TagGlyph icon={card.icon} sx={{ fontSize: 16, flexShrink: 0, color: card.color }} />
      <Typography component="h2" variant="subtitle2" fontWeight={700} translate="no" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', lineHeight: 1.3 }}>
        {card.name}
      </Typography>
      <Typography data-testid="tag-index-card-count" variant="caption" sx={{ color: 'text.secondary', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
        {card.books.length}
      </Typography>
    </Box>
    <Box component="ul" aria-label={card.name} sx={{ listStyle: 'none', m: 0, p: 0.5 }}>
      {card.books.map((book) => (
        <Box component="li" key={book.freeDrive ? `${book.freeDrive.mountId}/${book.freeDrive.fileId}` : book.driveFileId ?? `${book.folder}/${book.filename}`} sx={{ m: 0, p: 0 }}>
          <Box
            component="a"
            data-testid="tag-index-book"
            href={book.freeDrive ? accountScopedResourceUrl(freeDriveViewerHref(book.freeDrive, book.folder, book.filename)) : viewerUrl(book)}
            target={book.freeDrive ? '_blank' : undefined}
            rel={book.freeDrive ? 'noopener' : undefined}
            title={`${book.folder} / ${book.filename}`}
            translate="no"
            onClick={(event: ReactMouseEvent<HTMLAnchorElement>) => {
              if (book.freeDrive || event.button !== 0 || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              openViewer(book);
            }}
            sx={{
              display: 'block',
              px: 0.75,
              py: '3px',
              borderRadius: 0.5,
              fontSize: '0.72rem',
              lineHeight: 1.4,
              color: 'text.secondary',
              textDecoration: 'none',
              overflowWrap: 'anywhere',
              cursor: 'pointer',
              '&:hover': { bgcolor: 'action.hover', color: 'text.primary' },
              '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2, color: 'text.primary' },
            }}
          >
            {book.title}
          </Box>
        </Box>
      ))}
    </Box>
  </Box>;
});
