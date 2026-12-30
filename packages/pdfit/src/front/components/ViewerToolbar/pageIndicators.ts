import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Theme } from '@mui/material/styles';
import { amber, blue, cyan, deepOrange, pink, teal } from '@mui/material/colors';
import type { CommentBook } from '../../../common/protocol/book-comments/index.js';
import type { OcrScanBook } from '../../api/ocr.js';
import { IndicatorVisibility } from '../../model/indicatorVisibility.js';
import { BookCommentPages, emptyBookCommentPages } from '../../model/bookCommentPages.js';
import { getOcrScanModel } from '../../model/ocrScanModel.js';
import { scanPageColor } from './scanPageAppearance.js';
import { pageStatuses, type PageStatus } from '../PdfGpuViewer/pageScrollbarStatus.js';

const emptySubscribe = () => () => {};
const emptyStatus = () => null;

export type LaneValue = 'clip' | 'comment' | 'annotation' | PageStatus;
export type PageRun<T> = { value: T; start: number; end: number };

export function runs<T extends LaneValue>(pageCount: number, valueAtPage: (page: number) => T | undefined) {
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

export function indicatorColor(value: LaneValue | 'sticker', theme: Theme) {
  const dark = theme.palette.mode === 'dark';
  if (value === 'clip') return dark ? amber[400] : amber[800];
  if (value === 'comment') return dark ? teal[300] : teal[700];
  if (value === 'annotation' || value === 'sticker') return dark ? blue[300] : blue[700];
  if (value === 'script') return dark ? pink[200] : pink[600];
  if (value === 'partial') return dark ? deepOrange[300] : deepOrange[700];
  if (value === 'audio') return dark ? cyan[300] : cyan[800];
  return scanPageColor(value, theme);
}

// Both navigation controls subscribe to the same comment request and scan watcher.
export function usePageIndicators(bookmarks: readonly { pageIndex: number; pageDeleted?: boolean }[],
  annotations: readonly { pageIndex: number; type: string }[], scanBook?: OcrScanBook, commentBook?: CommentBook, revision?: string,
  preference?: IndicatorVisibility): PageIndicators {
  const visibility = useMemo(() => preference ?? new IndicatorVisibility(), [preference]);
  const comments = useMemo(() => commentBook ? new BookCommentPages(commentBook) : emptyBookCommentPages,
    [commentBook, revision]);
  const scan = scanBook && getOcrScanModel(scanBook.folder, scanBook.filename, scanBook.revision);
  useEffect(() => scan?.watchPages(), [scan]);
  const clipPages = useMemo(() => new Set(bookmarks.filter(item => !item.pageDeleted).map(item => item.pageIndex + 1)), [bookmarks]);
  return useMemo(() => {
    const annotationPages = new Set<number>();
    const stickerPages = new Set<number>();
    const drawingPages = new Set<number>();
    for (const { pageIndex, type } of annotations) {
      annotationPages.add(pageIndex + 1);
      (type === 'sticker' ? stickerPages : drawingPages).add(pageIndex + 1);
    }
    return { visibility, comments, scan, clipPages, annotationPages, stickerPages, drawingPages };
  }, [visibility, comments, scan, clipPages, annotations]);
}

export type PageIndicators = {
  visibility: IndicatorVisibility;
  comments: Pick<BookCommentPages, 'subscribe' | 'getSnapshot'>;
  scan?: Pick<ReturnType<typeof getOcrScanModel>, 'subscribe' | 'getPageStatus'>;
  clipPages: ReadonlySet<number>;
  annotationPages: ReadonlySet<number>;
  stickerPages: ReadonlySet<number>;
  drawingPages: ReadonlySet<number>;
};

export function usePageScan(scan: PageIndicators['scan'], pageCount: number) {
  const markers = useSyncExternalStore(scan?.subscribe ?? emptySubscribe, scan?.getPageStatus ?? emptyStatus, emptyStatus);
  const statusAt = useMemo(() => pageStatuses(markers), [markers]);
  const scanRuns = useMemo(() => markers ? runs(pageCount, statusAt) : [], [markers, pageCount, statusAt]);
  return { speech: markers?.speech, statusAt, scanRuns };
}
