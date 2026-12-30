import { memo, useMemo, type ComponentProps } from 'react';
import type { PdfGpuViewerController, PdfGpuViewerState } from '@pdfgpu/core';
import type { BookmarkRecord } from '../../../common/protocol/bookmarks/index.js';
import { projectAnnotationPages, type AnnotationPageProjection } from '../../annotation/coordinates.js';
import type { PageTextModel } from '../../viewer/text-selection/pageTextModel.js';
import { AnnotationLayer } from './AnnotationLayer.js';
import type { ClipTools } from './BookmarkActions.js';
import { BookmarkOverlayLayer } from './BookmarkOverlayLayer.js';
import { DocumentTextLayer } from './DocumentTextLayer.js';
import { useViewerSnapshot, useViewportVersion } from './viewportUpdates.js';

type AnnotationProps = Omit<ComponentProps<typeof AnnotationLayer>, 'controller' | 'viewportElement' | 'visiblePages' | 'pageProjections'>;
type Props = AnnotationProps & {
  controller: PdfGpuViewerController;
  viewport: HTMLDivElement;
  pageText: PageTextModel;
  bookmarks: readonly BookmarkRecord[];
  recentId: string | null;
  clipTools: ClipTools;
};

const EMPTY_PAGES = { visiblePages: [] as readonly number[], activePageIndex: 0 };
const EMPTY_PROJECTIONS = new Map<number, AnnotationPageProjection>();
const selectPages = (state: PdfGpuViewerState) => ({ visiblePages: state.visiblePages, activePageIndex: (state.activePage ?? 1) - 1 });

export const ViewerLayers = memo(function ViewerLayers({ controller, viewport, pageText, bookmarks, recentId, clipTools, ...annotation }: Props) {
  const { visiblePages, activePageIndex } = useViewerSnapshot(controller, EMPTY_PAGES, selectPages);
  return <>
    <DocumentTextLayer controller={controller} viewport={viewport} model={pageText} enabled={annotation.tool === 'select'} visiblePages={visiblePages} activePageIndex={activePageIndex} />
    <ProjectedAnnotations {...annotation} controller={controller} viewport={viewport} visiblePages={visiblePages} />
    <BookmarkOverlayLayer controller={controller} visiblePages={visiblePages} bookmarks={bookmarks} recentId={recentId} tools={clipTools} viewport={viewport} interactive={annotation.tool === 'bookmark'} />
  </>;
});

const ProjectedAnnotations = memo(function ProjectedAnnotations({ controller, viewport, visiblePages, ...props }: AnnotationProps & {
  controller: PdfGpuViewerController;
  viewport: HTMLDivElement;
  visiblePages: readonly number[];
}) {
  const annotated = useMemo(() => new Set(props.annotations.filter(item => item.type !== 'text' || !item.geometry.margin)
    .map(item => item.pageIndex)), [props.annotations]);
  const active = (props.tool !== 'select' && props.tool !== 'bookmark') || visiblePages.some(page => annotated.has(page));
  useViewportVersion(controller, active);
  const project = active ? projectAnnotationPages(controller, visiblePages) : EMPTY_PROJECTIONS;
  return <AnnotationLayer {...props} controller={controller} viewportElement={viewport} visiblePages={visiblePages} pageProjections={project} />;
});
