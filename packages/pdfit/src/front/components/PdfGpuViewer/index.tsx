import { outlineMissCache } from '../../viewer/outlineMissCache.js';
import { ChunkPdfProvider, fetchChunkManifest } from '../../viewer/chunks/index.js';
import { DismissibleAlert } from '../DismissibleAlert.js';
import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Box } from '@mui/material';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import {
  DEFAULT_COLOR_ADJUSTMENTS,
  createPdfDocumentEngine,
  createPdfGpuViewer,
  type PdfGpuColorAdjustments,
  type PdfGpuColorAdjustmentState,
  type PdfGpuViewerController,
  type PdfGpuViewerState,
  type PdfRasterProvider,
} from '@pdfgpu/core';
import type { ViewerStatePayload, ViewerStateReporter } from '../../api/viewerState.js';
import type { BookmarkRecord, UpdateBookmarkRequest } from '../../../common/protocol/bookmarks/index.js';
import type { PdfGpuCaptureResult } from '@pdfgpu/core';
import {
  createViewerInteractionState,
  normalizeViewerPage,
  reduceViewerInteraction,
  viewerModeFromParts,
} from '@pdfgpu/core';
import { interpolatePdfGpuDisplayProgress } from './loadingProgress.js';
import { PdfLoadingProgress } from '../PdfLoadingProgress.js';
import { ChunkLoadingProgress } from './ChunkLoadingProgress.js';
import type { ViewerToolModel } from '../../viewer/toolModel.js';
import { usePdfAnnotations } from './usePdfAnnotations.js';
import { ViewerPanel } from '../../model/viewerPanel.js';
import { ViewerPanelSlot } from '../viewer-popup/ViewerPanelSlot.js';
import { ToolbarButton, ViewerDownloadButton, ViewerToolbarFrame, type RenderViewerDocumentActions } from '../ViewerToolbar/index.js';
import { viewerBackgroundPalette, viewerBackgroundPreference } from '../../model/viewerBackgroundPreference.js';
import { RSC } from './resource.js';
import PdfOutlineDialog from '../PdfViewer/PdfOutlineDialog.js';
import { readPdfOutlineFromUrl } from '../../viewer/readPdfOutlineFromUrl.js';
import { getOutlineModel } from '../../viewer/outlineModel.js';
import { assistantTabId, type AssistantHost, type AssistantPanelRegistrar, type AssistantPanelControls } from '../../assistantHost.js';
import { comicSection } from '../../../common/protocol/study-comic/index.js';
import { getStudyComicModel } from '../study-comic/model.js';
import { assistantOutlineState, matchAssistantOutline, runAssistantOutlineAction } from '../../viewer/assistantOutline.js';
import { runAssistantIndexAction } from '../../viewer/assistantIndex.js';
import { getBookIndexModel } from '../../model/book-index/model.js';
import type { PdfPageEditOperation } from '../../../common/protocol/pdf-page-edit/index.js';
import { PDF_PAGE_EDIT_MAX_BYTES } from '../../../common/protocol/pdf-page-edit/index.js';
import { downloadExportFile, exportBaseName, formatDocumentExportMarkdown, loadDocumentExportBundle, originalPdfDownloadUrl } from '../../export/documentExport.js';
import type { BookstoreOutlineLookup } from '../../../common/outlines/bookstoreOutline.js';
import type { OutlineReader, PdfOutlineStorage } from '../../viewer/storedOutline.js';
import { ClipCommentLayer } from './ClipCommentLayer.js';
import { BookmarkSidebar } from './BookmarkSidebar.js';
import { useBookmarkEditor } from './BookmarkEditorDialog.js';
import { BookmarkCapturePreview } from './BookmarkOverlayLayer.js';
import { usePdfBookmarks, waitForCaptureDetail } from './usePdfBookmarks.js';
import { AnnotationControls } from './AnnotationControls.js';
import { canvasDragHandlers, CanvasMoveSurface, PositionedCanvas } from './CanvasMoveSurface.js';
import { useCanvasMove } from './useCanvasMove.js';
import { usePdfPan } from './usePdfPan.js';
import { ViewerLayers } from './ViewerLayers.js';
import { ReaderToolbar } from './ReaderToolbar.js';
import { OpeningPageSurface } from './OpeningPageSurface.js';
import { PageScrollbar, PAGE_SCROLLBAR_WIDTH } from './PageScrollbar.js';
import { createReadingClock, trackReading } from '../../model/calendar/tracker.js';
import { localDate } from '../../model/calendar/clock.js';
import type { ReadingBook } from '../../../common/protocol/calendar/index.js';
import type { CommentBook } from '../../../common/protocol/book-comments/index.js';
import { HandGestureButton } from '../../viewer/hand-gestures/HandGestureButton.js';
import { HandGestureSession } from '../../viewer/hand-gestures/session.js';
import type { GestureCommand } from '../../model/media-inputs/gestureBindings.js';
import { useViewerSnapshot } from './viewportUpdates.js';
import { PageTextModel } from '../../viewer/text-selection/pageTextModel.js';
import { PageTextSource } from '../../viewer/text-selection/pageTextSource.js';
import { ViewerOpeningModel } from '../../model/viewerOpening.js';
import { DocumentLoadSource } from '../../viewer/documentLoadSource.js';
import { activePdfTextSelection, lineRects, selectedPdfText, selectPdfPhrase } from '../../viewer/text-selection/selectionDom.js';
import { createCtrlWheelZoom, forwardPageModeWheel } from '../viewerWheel.js';
import { useNonPassiveWheel } from '../useNonPassiveWheel.js';
import { DEFAULT_VIEWER_ZOOM } from '../PdfViewer/pdfDisplayScale.js';
import { usePageSwipe } from '../usePageSwipe.js';
import { PageEditLayer } from '../page-edit/PageEditLayer.js';
import type { OnPageEditSaved, PageEditModel } from '../page-edit/model.js';
import type { AnnotationTool, AnnotationStyle } from '../../../common/protocol/annotations/index.js';
import { layerPointToPagePoint, projectAnnotationPages } from '../../annotation/coordinates.js';
import { annotationFromGesture } from '../../annotation/model.js';
import { createBrowserUuid } from '../../browserUuid.js';
import { subscribeBookContentChanges } from '../../model/bookContentEvents.js';
import { pageRevisionFromUrl } from '../../api/pageRevision.js';
import {
  nextSpreadToggleMemory,
  readSpreadCoverPreference,
  spreadToggleTarget,
  spreadRowPages,
  writeSpreadCoverPreference,
  type SpreadCover,
  type SpreadToggleMemory,
} from '../../viewer/spreadPairing.js';

// see docs/internals.md#webgpu-viewer-contract

type Props = {
  url: string;
  readOnly?: boolean;
  loadSource?: DocumentLoadSource;
  progressHost: HTMLElement | null;
  previewRevision?: string;
  onPreviewConflict?: () => Promise<string | null | undefined>;
  documentId?: string;
  pageEdit?: { model: PageEditModel; onSaved: OnPageEditSaved };
  assistantViewer?: { register(host: AssistantHost): () => void; book: { folder: string; filename: string; driveFileId?: string };
    access?: 'local' | 'free-drive' | 'sample';
    captureClip?: (capture: PdfGpuCaptureResult, update: UpdateBookmarkRequest) => Promise<BookmarkRecord>;
    openPanel(panel: string, page: number, pageCount: number, args: Record<string, unknown>): boolean;
    panelAction?: (panel: string, operation: string) => unknown | Promise<unknown>;
    execute?: (action: string, args: Record<string, unknown>, page: number, pageCount: number, navigate: (page: number) => void) => Promise<unknown>;
    fullscreen?: () => boolean;
    setFullscreen?: (fullscreen: boolean) => void };
  initialPage?: number | null;
  initialScale?: number;
  initialFitMode?: 'none' | 'width' | 'height';
  initialViewMode?: 'scroll' | 'single' | 'double';
  colorAdjustments: PdfGpuColorAdjustmentState;
  onColorAdjustmentsChange: (adjustments: PdfGpuColorAdjustments) => void;
  initialScrollTop?: number;
  onStateChange?: ViewerStateReporter;
  onPageChange?: (page: number) => void;
  uiHidden?: boolean;
  documentActions?: RenderViewerDocumentActions;
  onDownload?: () => void;
  pageOcrAction?: RenderViewerDocumentActions;
  floatingPanel?: (onPage: (page: number) => void, pageCount: number, currentPage: number) => ReactNode;
  scanBook?: import('../../api/ocr.js').OcrScanBook;
  readingBook?: ReadingBook;
  commentBook?: CommentBook;
  bookmarks?: BookmarkRecord[];
  openClipsOnMount?: boolean;
  onBookmarkCaptured?: (capture: PdfGpuCaptureResult) => Promise<BookmarkRecord | void>;
  onBookmarkUpdated?: (id: string, request: UpdateBookmarkRequest) => Promise<void>;
  onBookmarkDeleted?: (id: string) => Promise<void>;
  onBookmarkRefresh?: () => void | Promise<unknown>;
  /** Stored table of contents for this book. Without it the outline is read from the PDF each time and not stored. */
  outlineStorage?: PdfOutlineStorage | null;
  comicBook?: { folder: string; filename: string; driveFileId?: string; sourceRevision?: string };
  outlineLookup?: BookstoreOutlineLookup;
};

const EMPTY_STATE: PdfGpuViewerState = {
  backend: 'unsupported',
  zoom: DEFAULT_VIEWER_ZOOM,
  pageCount: 0,
  provider: 'in-memory',
  engine: 'in-memory',
  viewMode: 'single',
  spreadPlacement: 'first-right',
  spreadPairing: 'alone',
  fitMode: 'none',
  scrollMode: 'continuous',
  queueDepth: 0,
  renderQuality: 'idle',
  detailDpi: 192,
  visiblePages: [],
  loading: true,
  loadPhase: 'opening',
  loadProgress: 0,
  loadProgressDeterminate: false,
  loadedPages: 0,
  loadPageCount: 0,
  error: null,
  activePage: undefined,
  colorAdjustments: DEFAULT_COLOR_ADJUSTMENTS,
};

const selectControls = ({ activePage, backend, deskew, fitMode, loadPhase, pageCount, scrollMode, spreadPairing, viewMode, zoom }: PdfGpuViewerState) => ({
  activePage, backend, deskew, fitMode, loadPhase, pageCount, scrollMode, spreadPairing, viewMode, zoom,
});
const EMPTY_CONTROLS = selectControls(EMPTY_STATE);
const selectStatus = ({ activePage, backend, error, loading, loadPhase, loadProgress, loadProgressDeterminate, pageCount, renderQuality }: PdfGpuViewerState) => ({
  activePage, backend, error, loading, loadPhase, loadProgress, loadProgressDeterminate, pageCount, renderQuality,
});
const emptySubscribe = () => () => undefined;
const emptySnapshot = () => 0;

const EMPTY_STATUS = selectStatus(EMPTY_STATE);
const NO_BOOKMARKS: BookmarkRecord[] = [];

function toLegacyViewMode(state: PdfGpuViewerState): ViewerStatePayload['viewMode'] {
  if (state.scrollMode === 'continuous') return 'scroll';
  return state.viewMode === 'spread' ? 'double' : 'single';
}

const PdfGpuViewer = memo(function PdfGpuViewer({
  url,
  loadSource: suppliedSource,
  progressHost,
  previewRevision,
  onPreviewConflict,
  documentId = url,
  pageEdit,
  assistantViewer,
  initialPage,
  initialScale,
  initialFitMode,
  initialViewMode,
  colorAdjustments,
  onColorAdjustmentsChange,
  initialScrollTop,
  onStateChange,
  onPageChange,
  uiHidden = false,
  documentActions,
  onDownload,
  readOnly = false,
  pageOcrAction,
  floatingPanel,
  scanBook,
  bookmarks = NO_BOOKMARKS,
  openClipsOnMount = false,
  readingBook,
  commentBook,
  onBookmarkCaptured,
  onBookmarkUpdated,
  onBookmarkDeleted,
  onBookmarkRefresh,
  outlineStorage,
  comicBook,
  outlineLookup,
}: Props) {
  const { t, ui, language } = usePdfitI18n();
  const loadSource = useMemo(() => suppliedSource ?? (/^\/api\/(?:book-sharing|drive\/mounts)\//.test(url)
    ? new DocumentLoadSource() : undefined), [suppliedSource, url]);
  const viewportRef = useRef<HTMLDivElement>(null);
  const assistantPanels = useRef(new Map<string, AssistantPanelControls>());
  const registerAssistantPanel = useCallback<AssistantPanelRegistrar>((panel, open) => {
    assistantPanels.current.set(panel, open);
    return () => { if (assistantPanels.current.get(panel) === open) assistantPanels.current.delete(panel); };
  }, []);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const viewportId = useId();
  const [controller, setController] = useState<PdfGpuViewerController | null>(null);
  const canvasMove = useCanvasMove(documentId, controller, viewportRef, uiHidden);
  const annotation = usePdfAnnotations(documentId, url, !readOnly);
  const assistantAnnotation = useRef(annotation);
  assistantAnnotation.current = annotation;
  const pageText = useMemo(() => new PageTextModel(), [url]);
  const outlinePanel = useMemo(() => new ViewerPanel(), [documentId]);
  const openOutline = outlinePanel.open;
  const outlineId = useId();
  const readOutline = useCallback<OutlineReader>((signal, observer, imported, force) => (
    readPdfOutlineFromUrl(loadSource?.pdfSource(url) ?? url, outlineLookup, signal, observer, imported, force ? undefined : outlineMissCache(url))
  ), [url, outlineLookup, loadSource]);
  const clipPanelId = useId();
  const clipArmed = annotation.tool === 'bookmark';
  useEffect(() => {
    if (uiHidden) annotation.selectTool('select');
  }, [uiHidden, annotation.selectTool]);
  const bookmark = usePdfBookmarks({ enabled: clipArmed, controller, onCaptured: onBookmarkCaptured });
  const clips = useBookmarkEditor(clipArmed, bookmarks, onBookmarkUpdated, onBookmarkDeleted, onBookmarkRefresh);
  useEffect(() => {
    if (!openClipsOnMount || !onBookmarkCaptured) return;
    annotation.toolModel.activate('bookmark');
  }, [openClipsOnMount, annotation.toolModel, onBookmarkCaptured]);
  const pan = usePdfPan(viewportRef, annotation.tool === 'select', () => {
    annotation.setSelectedId(null);
    activePdfTextSelection()?.selection.removeAllRanges();
  }, 'native');
  const zoomOnCtrlWheel = useMemo(createCtrlWheelZoom, [url]);
  // Capture Ctrl+wheel before the core can zoom again or the select tool can scroll.
  const surfaceWheelRef = useNonPassiveWheel<HTMLDivElement>((event) => {
    if (zoomOnCtrlWheel(event, changeWheelZoom) || openingLocked) return;
    const viewport = viewportRef.current;
    if (controller?.getState().scrollMode === 'page') forwardPageModeWheel(event, viewport, true);
    else if (viewport && event.target instanceof Element && event.target.closest('[role="scrollbar"]')) {
      if (event.shiftKey || !event.deltaY) return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      viewport.scrollTop += event.deltaY * scale;
    } else if (annotation.tool === 'select') pan.wheel(event);
  }, true);
  const canvasFrameRef = useCallback((element: HTMLDivElement | null) => {
    canvasMove.frameRef.current = element;
    surfaceWheelRef(element);
  }, [canvasMove.frameRef, surfaceWheelRef]);
  const [initError, setInitError] = useState<false | 'gpu' | 'document'>(false);
  const previousView = useRef<{ documentId: string; url: string; state: PdfGpuViewerState } | null>(null);
  const initialViewAppliedRef = useRef<{
    controller: PdfGpuViewerController;
    page: number | null | undefined;
    scrollTop: number | undefined;
  } | null>(null);

  const state = useViewerSnapshot(controller, EMPTY_CONTROLS, selectControls);
  const fullscreenFit = useRef<{ controller: PdfGpuViewerController; mode: PdfGpuViewerState['fitMode']; zoom: number } | null>(null);
  useLayoutEffect(() => {
    if (!controller) return;
    const { fitMode, zoom } = controller.getState();
    if (uiHidden) {
      if (fitMode === 'none') return;
      // Hiding the toolbars resizes the viewport. Pause automatic fitting before the next frame.
      fullscreenFit.current = { controller, mode: fitMode, zoom };
      controller.setFitMode('none');
      return;
    }
    const previous = fullscreenFit.current;
    fullscreenFit.current = null;
    if (previous?.controller !== controller || fitMode !== 'none' || previous.zoom !== zoom) return;
    controller.setFitMode(previous.mode);
    // A window resized during fullscreen may no longer fit at the same zoom.
    if (controller.getState().zoom !== zoom) controller.setZoom(zoom);
  }, [controller, uiHidden]);
  const inverted = colorAdjustments.invert;
  useLayoutEffect(() => { controller?.setColorAdjustments(colorAdjustments); }, [controller, colorAdjustments]);
  const opening = useMemo(() => previewRevision ? new ViewerOpeningModel(url, previewRevision) : undefined, [url, previewRevision]);
  useSyncExternalStore(opening?.subscribe ?? emptySubscribe, opening?.getSnapshot ?? emptySnapshot);
  const { folder, filename, source } = readingBook ?? {};
  const clock = useMemo(() => filename && folder !== undefined && source !== undefined
    ? createReadingClock({ folder, filename, source }) : undefined, [folder, filename, source]);
  useEffect(() => clock && trackReading(clock, controller, opening), [clock, controller, opening]);
  const openingLocked = opening?.locked ?? false;
  const useOriginal = opening?.useOriginal ?? false;
  const revisionAlias = pageEdit?.model.getDocumentAlias();
  useLayoutEffect(() => { if (viewportRef.current) viewportRef.current.inert = openingLocked; }, [openingLocked]);
  const openingPage = opening?.page;
  const openingImage = openingLocked ? opening?.image : undefined;
  const openingCompanion = openingImage && state.viewMode === 'spread'
    ? spreadRowPages(openingImage.page, openingImage.pageCount, state.spreadPairing)
      .find(page => !opening?.getImage(page))
    : undefined;
  useLayoutEffect(() => { opening?.prioritizeCompanion(openingCompanion); }, [opening, openingCompanion]);
  const pageCount = openingLocked ? openingImage?.pageCount ?? 0 : state.pageCount;
  const [previewZoom, setPreviewZoom] = useState<number | null>(null);
  const pendingDisplay = useRef<{ opening: ViewerOpeningModel; apply: (live: PdfGpuViewerController) => void }[]>([]);
  const withDisplayController = useCallback((apply: (live: PdfGpuViewerController) => void) => {
    if (controller) apply(controller);
    else if (opening?.locked) pendingDisplay.current.push({ opening, apply });
  }, [controller, opening]);
  useLayoutEffect(() => {
    if (controller) {
      for (const action of pendingDisplay.current.splice(0)) if (action.opening === opening) action.apply(controller);
    }
  }, [controller, opening]);
  const changeDisplayScale = useCallback((apply: (live: PdfGpuViewerController) => void) => withDisplayController(live => {
    const { activePage, zoom } = live.getState();
    apply(live);
    // A scale change rebuilds page offsets; keep the selected page in view.
    if (!opening?.locked && activePage !== undefined && live.getState().zoom !== zoom) live.scrollToPage(activePage - 1);
  }), [opening, withDisplayController]);
  const setDisplayZoom = useCallback((zoom: number) => changeDisplayScale(live => live.setZoom(zoom)), [changeDisplayScale]);
  const changeWheelZoom = (points: number) => changeDisplayScale(live => {
    const { zoom, fitMode } = live.getState();
    const current = opening?.locked && previewZoom != null && fitMode !== 'none' ? previewZoom : zoom;
    live.setZoom((Math.round(current * 100) + points) / 100);
  });
  const stepDisplayZoom = useCallback((direction: -1 | 1) => changeDisplayScale(live => {
    if (opening?.locked && previewZoom != null && live.getState().fitMode !== 'none') live.setZoom(previewZoom * 1.1 ** direction);
    else if (direction === 1) live.zoomIn();
    else live.zoomOut();
  }), [changeDisplayScale, opening, previewZoom]);
  const fitDisplay = useCallback((mode: 'width' | 'height' | 'page') => changeDisplayScale(live => live.setFitMode(mode)), [changeDisplayScale]);
  const latestOpeningInput = useRef({ initialPage, initialScrollTop, onPreviewConflict });
  latestOpeningInput.current = { initialPage, initialScrollTop, onPreviewConflict };
  const activePage = state.activePage;
  const visiblePage = openingLocked ? opening?.shownPage :
    activePage && opening?.isPainted(activePage - 1) === false ? undefined : activePage;
  const currentPage = openingLocked
    ? normalizeViewerPage(openingImage?.page ?? openingPage ?? initialPage ?? 1, pageCount || Number.MAX_SAFE_INTEGER,
      state.viewMode === 'spread' ? 'double' : 'single', state.spreadPairing)
    : activePage ?? 1;
  const goToPage = useCallback((page: number) => {
    if (opening?.locked) { opening.navigate(page); return; }
    if (!controller) return;
    const current = controller.getState();
    const mode = viewerModeFromParts(current.scrollMode, current.viewMode);
    const target = normalizeViewerPage(page, current.pageCount, mode, current.spreadPairing);
    controller.scrollToPage(target - 1);
  }, [controller, opening]);
  const stepPage = useCallback((direction: -1 | 1) => {
    const mode = state.viewMode === 'spread' ? 'double' : 'single';
    const page = currentPage + direction * (mode === 'double' ? 2 : 1);
    goToPage(normalizeViewerPage(page, pageCount, mode, state.spreadPairing));
  }, [currentPage, goToPage, pageCount, state.spreadPairing, state.viewMode]);
  const previousPage = useCallback(() => stepPage(-1), [stepPage]);
  const nextPage = useCallback(() => stepPage(1), [stepPage]);
  const gestureSession = useMemo(() => new HandGestureSession(), [documentId, controller]);
  useEffect(() => () => gestureSession.stop(), [gestureSession]);
  const runGestureCommand = useCallback((command: Exclude<GestureCommand, 'none'>) => {
    switch (command) {
      case 'nextPage': if (pageCount) return nextPage(); break;
      case 'previousPage': if (pageCount) return previousPage(); break;
      case 'firstPage': if (pageCount) return goToPage(1); break;
      case 'lastPage': if (pageCount) return goToPage(pageCount); break;
      case 'zoomIn': return stepDisplayZoom(1);
      case 'zoomOut': return stepDisplayZoom(-1);
      case 'fitWidth': return fitDisplay('width');
      case 'fitHeight': return fitDisplay(state.viewMode === 'spread' ? 'page' : 'height');
    }
  }, [fitDisplay, goToPage, nextPage, pageCount, previousPage, state.viewMode, stepDisplayZoom]);
  const gestureControl = useMemo(() => <HandGestureButton session={gestureSession} runCommand={runGestureCommand} />,
    [gestureSession, runGestureCommand]);
  // A pairing switch lands on the new row containing the current page; switching straight
  // back returns to the page the reader switched from (see spreadPairing.ts).
  const spreadToggleMemoryRef = useRef<SpreadToggleMemory>(null);
  useEffect(() => { spreadToggleMemoryRef.current = null; }, [controller]);
  const selectSpreadCover = useCallback((next: SpreadCover) => withDisplayController(live => {
    const current = live.getState();
    writeSpreadCoverPreference(next);
    if (opening?.locked) { live.setSpreadPairing(next); return; }
    const page = current.activePage ?? 1;
    const target = spreadToggleTarget(spreadToggleMemoryRef.current, page);
    spreadToggleMemoryRef.current = nextSpreadToggleMemory(spreadToggleMemoryRef.current, page, current.pageCount, next);
    live.setSpreadPairing(next);
    if (target !== page) live.scrollToPage(target - 1);
  }), [opening, withDisplayController]);
  // A height-fitted page can still be wider than the viewport.
  const touchAction = clipArmed || (state.scrollMode === 'page' && state.fitMode === 'page') ? 'none'
    : state.scrollMode === 'page' && state.fitMode === 'height' ? 'pan-x' : 'auto';
  const pageSwipe = usePageSwipe(
    viewportRef,
    !openingLocked && state.scrollMode === 'page' && annotation.tool === 'select',
    () => goToPage(currentPage - (state.viewMode === 'spread' ? 2 : 1)),
    () => goToPage(currentPage + (state.viewMode === 'spread' ? 2 : 1)),
    state.fitMode === 'page' || state.fitMode === 'height',
  );

  useEffect(() => {
    const download = new AbortController();
    loadSource?.clear();
    let cancelled = false;
    let nextController: PdfGpuViewerController | null = null;
    let unowned: PdfRasterProvider | undefined;
    let stopPageText: (() => void) | undefined;
    let stopFrames: (() => void) | undefined;
    let coverFrame = 0;
    let frameDeadline: ReturnType<typeof setTimeout> | undefined;
    const previous = previousView.current;
    const restored = previous?.documentId === documentId && (previous.url !== url || useOriginal) ? previous.state : null;
    if (!useOriginal && previous && revisionAlias && pageRevisionFromUrl(previous.url) === revisionAlias && restored?.activePage) {
      opening?.navigate(restored.activePage);
    }
    const release = () => {
      if (download.signal.aborted) return;
      download.abort();
      loadSource?.clear();
      cancelAnimationFrame(coverFrame);
      clearTimeout(frameDeadline);
      stopFrames?.();
      stopPageText?.();
      opening?.cancel();
      nextController?.dispose();
      nextController = null;
      void unowned?.dispose();
      unowned = undefined;
      setController(null);
    };
    const fail = async (error: unknown, chunks = false) => {
      if (download.signal.aborted) return;
      const view = nextController?.getState();
      const page = opening?.locked ? opening.page : view?.activePage ?? opening?.page ?? 1;
      if (view?.pageCount) previousView.current = { documentId, url, state: view };
      const { status, code } = (error ?? {}) as { status?: number; code?: string };
      release();
      if (code !== 'ACCOUNT_MISMATCH' && opening) {
        if (status === 409) {
          const revision = await latestOpeningInput.current.onPreviewConflict?.();
          if (cancelled || (revision && revision !== opening.revision)) return;
        }
        if (chunks && !useOriginal && (status === 202 || status === 404 || status === 409 || status === 422)) {
          opening.fallback(page);
          return;
        }
      }
      opening?.navigate(page);
      opening?.fail();
      console.error('[pdfit] PDFGPU viewer unavailable', { error, documentUrl: url });
      setInitError(chunks || typeof status === 'number' ? 'document' : 'gpu');
    };

    const initialize = async () => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      if (!('gpu' in navigator) || !navigator.gpu) {
        setInitError('gpu');
        opening?.fail();
        return;
      }

      let checkingManifest = !!opening && !useOriginal;
      try {
        const manifest = checkingManifest
          ? await fetchChunkManifest(url, download.signal, opening?.page) : undefined;
        if (cancelled) return;
        checkingManifest = false;
        let chunk: ChunkPdfProvider | undefined;
        let provider: PdfRasterProvider;
        if (manifest && opening) {
          chunk = new ChunkPdfProvider({
            url, manifest, initialPage: opening.page,
            onProgress: loadSource?.beginChunks(manifest.chunks),
            onConflict: () => void fail({ status: 409 }, true),
            onError: error => void fail(error, true),
          });
          provider = chunk;
        } else {
          // A cold or unsupported book uses the existing preview and full-file path.
          if (opening) {
            void opening.start(opening.page, code => void fail({ status: 409, code }));
            loadSource?.start(url, download.signal);
          }
          const engine = await createPdfDocumentEngine({ poolSize: 4 });
          if (download.signal.aborted) { await engine.dispose(); return; }
          loadSource?.observeOpen(engine, url, download.signal);
          provider = engine;
        }
        unowned = provider;
        const live = await createPdfGpuViewer({
          container: viewport,
          provider,
          providerKind: chunk ? 'webapi' : 'in-memory',
          transparentBackground: true,
          initialZoom: restored?.zoom ?? initialScale ?? DEFAULT_VIEWER_ZOOM,
          minZoom: 0.25,
          maxZoom: 5,
          viewMode: restored?.viewMode ?? (initialViewMode === 'double' ? 'spread' : 'single'),
          // Reader's two-page pairing, shared with the PDF.js viewer (default (1,2),(3,4)).
          spreadPairing: restored?.spreadPairing ?? readSpreadCoverPreference(),
          fitMode: restored?.fitMode ?? (initialFitMode === 'height' && initialViewMode === 'double' ? 'page' : initialFitMode ?? 'none'),
          scrollMode: restored?.scrollMode ?? (initialViewMode === 'scroll' ? 'continuous' : 'page'),
          overscanPages: 2,
          pageGap: 16,
          spreadGap: 20,
          detailDpi: 192,
        });

        unowned = undefined;
        if (download.signal.aborted) {
          live.dispose();
          return;
        }
        nextController = live;
        if (live.getState().backend !== 'webgpu') {
          release();
          setInitError('gpu');
          opening?.fail();
          return;
        }

        setInitError(false);
        setController(live);
        const connectText = () => {
          const source = new PageTextSource(chunk ?? loadSource?.pdfSource(url) ?? url, provider);
          const disconnect = pageText.connect(source.read);
          stopPageText = () => { disconnect(); source.dispose(); };
        };
        if (chunk && opening) {
          chunk.attach(live, opening.page);
          stopFrames = live.subscribePresentedFrame(frame => opening.presented(frame.paintedPageIndices));
          const input = latestOpeningInput.current;
          if (opening.page !== (input.initialPage ?? 1)) {
            // A navigation command arrived while GPU initialization was pending.
            initialViewAppliedRef.current = { controller: live, page: input.initialPage, scrollTop: input.initialScrollTop };
          }
          opening.showChunks();
        } else if (opening) {
          stopFrames = live.subscribePresentedFrame(frame => {
            if (!opening.locked || opening.status === 'error') return;
            const view = live.getState();
            const mode = viewerModeFromParts(view.scrollMode, view.viewMode);
            const destination = Math.min(opening.page, view.pageCount);
            const lead = normalizeViewerPage(destination, view.pageCount, mode, view.spreadPairing);
            const row = view.viewMode === 'spread' ? spreadRowPages(lead, view.pageCount, view.spreadPairing) : [lead];
            if (!row.includes(frame.activePage)) return;
            cancelAnimationFrame(coverFrame);
            const requested = opening.page;
            coverFrame = requestAnimationFrame(() => {
              const latest = live.getState();
              const visible = row.map(page => page - 1).filter(index => latest.visiblePages.includes(index));
              if (cancelled || !opening.locked || opening.status === 'error' || opening.page !== requested ||
                  latest.activePage !== frame.activePage || latest.viewMode !== view.viewMode ||
                  latest.spreadPairing !== view.spreadPairing || latest.fitMode !== view.fitMode ||
                  latest.zoom !== view.zoom || latest.scrollMode !== view.scrollMode ||
                  !visible.length || !visible.every(index => frame.paintedPageIndices.includes(index))) return;
              clearTimeout(frameDeadline);
              const input = latestOpeningInput.current;
              initialViewAppliedRef.current = { controller: live, page: input.initialPage, scrollTop: input.initialScrollTop };
              connectText();
              opening.complete();
              stopFrames?.();
            });
          });
        }
        if (download.signal.aborted) return;
        await live.load(url, opening ? { initialPage: opening.page } : undefined);
        if (download.signal.aborted) return;
        if (opening && !chunk && opening.locked) {
          if (restored?.deskew) live.setDeskew(true);
          live.scrollToPage(opening.page - 1);
          frameDeadline = setTimeout(() => { if (opening.locked) opening.fail(); }, 10000);
          return;
        }
        if (restored?.deskew) live.setDeskew(true);
        if (!stopPageText) connectText();
      } catch (error) {
        await fail(error, checkingManifest);
      }
    };

    void initialize();
    return () => {
      cancelled = true;
      const view = nextController?.getState();
      if (view?.loadPhase === 'ready') previousView.current = { documentId, url, state: view };
      release();
    };
  }, [documentId, initialFitMode, initialScale, initialViewMode, loadSource, opening, pageText, revisionAlias, url, useOriginal]);

  useLayoutEffect(() => {
    if (opening?.locked && initialPage != null) opening.navigate(initialPage);
  }, [initialPage, opening]);

  useLayoutEffect(() => {
    if (openingLocked && controller && state.pageCount && openingPage != null) controller.scrollToPage(openingPage - 1);
  }, [controller, openingLocked, openingPage, state.pageCount, state.scrollMode, state.spreadPairing, state.viewMode]);

  useEffect(() => {
    if (visiblePage !== undefined) onPageChange?.(visiblePage);
  }, [visiblePage, onPageChange]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (openingLocked || !controller || !viewport || !onStateChange) return;
    let last: Omit<ViewerStatePayload, 'uiHidden'> | undefined;
    const report = () => {
      const snapshot = controller.getState();
      if (!snapshot.activePage || opening?.isPainted(snapshot.activePage - 1) === false) return;
      const paused = fullscreenFit.current;
      const fitMode = snapshot.fitMode === 'none' && paused?.controller === controller && paused.zoom === snapshot.zoom
        ? paused.mode : snapshot.fitMode;
      const next: Omit<ViewerStatePayload, 'uiHidden'> = {
        page: snapshot.activePage,
        scale: snapshot.zoom,
        fitMode: fitMode === 'page' ? snapshot.viewMode === 'spread' ? 'height' : 'none' : fitMode,
        viewMode: toLegacyViewMode(snapshot),
        inverted,
        scrollTop: viewport.scrollTop,
      };
      if (last && next.page === last.page && next.scale === last.scale && next.fitMode === last.fitMode
        && next.viewMode === last.viewMode && next.inverted === last.inverted && next.scrollTop === last.scrollTop) return;
      last = next;
      onStateChange(next);
    };
    const unsubscribeState = controller.subscribe(report);
    const unsubscribeViewport = controller.subscribeViewport(report);
    const unsubscribePaint = opening?.subscribe(report);
    report();
    return () => { unsubscribeState(); unsubscribeViewport(); unsubscribePaint?.(); };
  }, [controller, inverted, onStateChange, opening, openingLocked]);

  useEffect(() => {
    // @pdfgpu/core >= 0.1.10 binds the same paging keys on its focused viewport and calls
    // preventDefault when it navigates. This window listener covers focus outside the
    // viewport only; handling an already-consumed event would page twice.
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      const editable = !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (!pageCount || editable || target?.closest('[role="dialog"]')) return;
      const transition = reduceViewerInteraction(
        createViewerInteractionState({
          page: currentPage,
          pageCount,
          mode: viewerModeFromParts(state.scrollMode, state.viewMode),
          pairing: state.spreadPairing,
        }),
        { type: 'key', key: event.key, editableTarget: false },
      );
      if (transition.preventDefault) event.preventDefault();
      for (const effect of transition.effects) {
        if (effect.type === 'navigate') goToPage(effect.page);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [currentPage, goToPage, pageCount, state.scrollMode, state.spreadPairing, state.viewMode]);

  // PDFGPU has built the page layout when rendering starts. Restore the position
  // before that layout becomes interactive. See apps/pdfit/docs/internals.md#decisions.
  useLayoutEffect(() => {
    if (openingLocked || !controller || (state.loadPhase !== 'rendering' && state.loadPhase !== 'ready')) return;
    const applied = initialViewAppliedRef.current;
    if (applied?.controller === controller && applied.page === initialPage && applied.scrollTop === initialScrollTop) return;
    initialViewAppliedRef.current = { controller, page: initialPage, scrollTop: initialScrollTop };
    if (initialPage != null) goToPage(initialPage);
    if (initialScrollTop && initialScrollTop > 0 && viewportRef.current) {
      viewportRef.current.scrollTop = initialScrollTop;
    }
  }, [controller, goToPage, initialPage, initialScrollTop, openingLocked, state.loadPhase]);

  const changePageLayout = useCallback((next: 'single' | 'double') => withDisplayController(live => {
    const current = live.getState();
    const layout = next === 'double' ? 'spread' : 'single';
    if (layout === current.viewMode) return;
    const page = current.activePage ?? 1;
    const fit = next === 'double'
      ? current.fitMode === 'height' || current.fitMode === 'page' ? 'page' : 'width'
      : current.fitMode === 'page' ? 'height' : current.fitMode;
    live.setViewMode(layout, fit);
    if (!opening?.locked) live.scrollToPage(page - 1);
  }), [opening, withDisplayController]);

  const toggleContinuousScroll = useCallback(() => withDisplayController(live => {
    const current = live.getState();
    const page = current.activePage ?? 1;
    live.setScrollMode(current.scrollMode === 'continuous' ? 'page' : 'continuous');
    if (!opening?.locked) live.scrollToPage(page - 1);
  }), [opening, withDisplayController]);

  const previousSelection = useRef('');
  useEffect(() => {
    previousSelection.current = '';
    if (!assistantViewer) return;
    const remember = () => {
      const active = activePdfTextSelection();
      if (active?.layer instanceof HTMLElement && canvasMove.frameRef.current?.contains(active.layer)) {
        previousSelection.current = selectedPdfText(active.layer).slice(0, 32_000);
      }
    };
    document.addEventListener('selectionchange', remember);
    return () => document.removeEventListener('selectionchange', remember);
  }, [documentId, assistantViewer, canvasMove.frameRef]);

  useEffect(() => assistantViewer && subscribeBookContentChanges(assistantViewer.book, kind => {
    if (kind === 'annotation') annotation.refresh();
  }), [assistantViewer?.book, annotation.refresh]);

  useLayoutEffect(() => {
    if (!assistantViewer || !controller) return;
    const outline = getOutlineModel(readOutline, outlineStorage);
    const documentRevision = () => pageEdit?.model.getDocumentRevision() ?? pageRevisionFromUrl(url);
    const outlineState = () => assistantOutlineState(outline);
    const snapshot = () => {
      const current = controller.getState();
      const activeAnnotation = assistantAnnotation.current;
      return { tabId: assistantTabId(), surface: 'viewer' as const, book: assistantViewer.book,
        revision: documentRevision() ?? undefined, page: current.activePage ?? 1, pageCount: current.pageCount || undefined,
        selection: previousSelection.current || undefined, outline: outlineState(),
        viewer: { documentId, access: assistantViewer.access ?? 'local', readOnly, layout: current.viewMode === 'spread' ? 'double' : 'single', continuous: current.scrollMode === 'continuous',
          today: localDate(), readingBook: source !== undefined ? { folder, filename, source } : undefined,
          zoom: Math.round(current.zoom * 100), fit: current.fitMode, coverAlone: current.spreadPairing === 'alone',
          deskew: current.deskew, ...current.colorAdjustments, tool: activeAnnotation.toolModel.getTool(),
          annotationStyle: activeAnnotation.displayedStyle, selectedAnnotation: activeAnnotation.selectedId,
          annotationSaveState: activeAnnotation.saveState, canUndo: activeAnnotation.canUndo, canRedo: activeAnnotation.canRedo, loadPhase: current.loadPhase,
          background: viewerBackgroundPreference.getColor(), canvas: canvasMove.model.isEnabled(), fullscreen: assistantViewer.fullscreen?.() ?? uiHidden,
          panX: viewportRef.current?.clientWidth ? canvasMove.model.position.x / viewportRef.current.clientWidth : 0,
          panY: viewportRef.current?.clientHeight ? canvasMove.model.position.y / viewportRef.current.clientHeight : 0 } };
    };
    const waitForPage = async (page: number) => {
      const current = controller.getState();
      const expected = normalizeViewerPage(page, current.pageCount, viewerModeFromParts(current.scrollMode, current.viewMode), current.spreadPairing);
      goToPage(page);
      for (let attempt = 0; attempt < 80; attempt++) {
        if (controller.getState().activePage === expected && opening?.isPainted(page - 1) !== false) return;
        await new Promise(resolve => window.setTimeout(resolve, 50));
      }
      throw new Error('Viewer page navigation did not finish.');
    };
    const unsubscribeOutline = outlineStorage?.subscribeChanges?.(outline.invalidate);
    // The stored highlight is geometry in PDF page units, taken from where the selected text is drawn.
    const highlightSelection = async (pageIndex: number, color?: string) => {
      const range = window.getSelection()?.getRangeAt(0);
      const layer = canvasMove.frameRef.current?.querySelector('[data-testid="annotation-layer"]');
      const projection = projectAnnotationPages(controller, [pageIndex]).get(pageIndex);
      if (!range || !layer || !projection) throw new Error('The page is not ready for annotation.');
      const origin = layer.getBoundingClientRect();
      const at = (x: number, y: number) => layerPointToPagePoint(projection, { x: x - origin.left, y: y - origin.top });
      const created = lineRects(Array.from(range.getClientRects())).map(line => annotationFromGesture({
        id: createBrowserUuid(), documentId, pageIndex, tool: 'highlight', start: at(line.left, line.top), end: at(line.right, line.bottom), points: [],
        style: { color: color ?? '#facc15', opacity: 0.35, strokeWidth: 1, fillColor: null },
      })).filter(item => item !== null);
      window.getSelection()?.removeAllRanges();
      if (!created.length) throw new Error('The text has no visible area to highlight.');
      assistantAnnotation.current.commit([...assistantAnnotation.current.annotations, ...created]);
      await new Promise<void>(resolve => window.setTimeout(resolve, 0));
      const saved = await assistantAnnotation.current.waitForWrites();
      if (!saved.complete) throw new Error('Annotation changes are not yet confirmed by the server.');
      return { page: pageIndex + 1, highlighted: created.length, ids: created.map(item => item.id) };
    };
    const unregisterHost = assistantViewer.register({ snapshot, async execute(action, args) {
      if (Object.prototype.hasOwnProperty.call(args, '__assistantRevision') && args.__assistantRevision !== (documentRevision() ?? undefined)) throw new Error('The PDF revision changed.');
      if (action === 'viewer.state') return snapshot();
      if (action === 'host.match_outline') return matchAssistantOutline(readOutline, args.entries);
      if (action === 'viewer.outline_stop') {
        outline.finishImportMatching();
        return assistantOutlineState(outline);
      }
      if (action === 'viewer.comic_open') {
        if (assistantViewer.access !== 'local' || !comicBook) throw new Error('Study comics are not available for this document.');
        if (!outline.pending && outline.needsLoad && outline.mode === 'view') await outline.load();
        const result = outline.visibleOutline;
        const entries = result?.status === 'ok' && (result.source === 'stored' || result.saved) ? result.entries : [];
        const section = entries.map((_entry, index) => comicSection(entries, index, controller.getState().pageCount)).find(item => item?.key === args.section);
        if (!section) throw new Error('Choose a section key of the saved table of contents.');
        openOutline();
        getStudyComicModel(outline).show(comicBook, section, language, args.manual === true);
        return { opened: section.key };
      }
      if (['viewer.outline', 'viewer.outline_log', 'viewer.outline_regenerate', 'viewer.outline_import', 'viewer.outline_set_page'].includes(action)) {
        if (action !== 'viewer.outline' && action !== 'viewer.outline_log' && assistantViewer.access !== 'local') {
          if (action !== 'viewer.outline_regenerate') throw new Error('Outline changes are not supported in this reader.');
        }
        const result = await runAssistantOutlineAction(outline, action, args, controller.getState().pageCount);
        if (action === 'viewer.outline_import' && args.save !== true) openOutline();
        return result;
      }
      const current = controller.getState();
      if (openingLocked || !['ready', 'rendering'].includes(current.loadPhase) || !current.pageCount) throw new Error('Viewer is not ready.');
      const existingClip = action === 'viewer.clip_recapture' ? bookmarks.find(item => item.id === args.id && !item.pageDeleted) : undefined;
      const page = typeof args.page === 'number' ? args.page : existingClip ? existingClip.pageIndex + 1 : current.activePage ?? 1;
      if (!Number.isInteger(page) || page < 1 || page > current.pageCount) throw new Error('Invalid PDF page.');
      if (action === 'viewer.gesture') {
        if (args.operation === 'start' && !gestureSession.active) await gestureSession.toggle(runGestureCommand);
        else if (args.operation === 'stop') gestureSession.stop();
        else if (args.operation !== 'state' && args.operation !== 'start') throw new Error('Invalid gesture control.');
        return { active: gestureSession.active, status: gestureSession.status };
      }
      if (action === 'viewer.index_import' || action === 'viewer.index_filter') {
        if (assistantViewer.access !== 'local') throw new Error('The book index is unavailable in this reader.');
        const index = getBookIndexModel(assistantViewer.book, documentRevision());
        const release = index.subscribe(() => undefined);
        try {
          const result = await runAssistantIndexAction(index, action, args, current.pageCount);
          if (action === 'viewer.index_filter' || args.save !== true) await assistantPanels.current.get('index')?.open({});
          return result;
        } finally { release(); }
      }
      if (action === 'viewer.panel') {
        const panel = args.panel, operation = args.operation;
        if (typeof panel !== 'string' || typeof operation !== 'string' || !['state', 'close', 'refresh'].includes(operation)) throw new Error('Invalid panel operation.');
        if (panel === 'outline') {
          if (operation === 'close') { if (outline.pending === 'change') throw new Error('The table of contents is being saved.'); if (outline.mode !== 'view') outline.cancel(); outlinePanel.close(); }
          if (operation === 'refresh') { if (outline.pending || outline.mode !== 'view') throw new Error('The table of contents is busy.'); await outline.load(); }
          return { open: outlinePanel.isOpen(), ...outlineState() };
        }
        if (panel === 'clips') {
          if (operation === 'close') annotation.toolModel.closeClipPanel();
          if (operation === 'refresh') await onBookmarkRefresh?.();
          return { open: annotation.toolModel.isClipPanelOpen() };
        }
        const controls = assistantPanels.current.get(panel);
        if (controls) {
          if (operation === 'state') return controls.state();
          if (operation === 'close' && controls.close) return controls.close();
          if (operation === 'refresh' && controls.refresh) return controls.refresh();
          throw new Error('Panel operation unavailable.');
        }
        const handled = await assistantViewer.panelAction?.(panel, operation);
        if (handled !== undefined) return handled;
        throw new Error('Panel unavailable.');
      }
      if (action === 'viewer.navigate' || action === 'viewer.select_text' || action === 'viewer.highlight_text') {
        previousSelection.current = '';
        await waitForPage(page);
        if (action === 'viewer.highlight_text' && (readOnly || assistantViewer.access === 'sample')) throw new Error('Annotations cannot be changed in this reader.');
        if (action === 'viewer.select_text' || action === 'viewer.highlight_text') {
          if (typeof args.text !== 'string' || !args.text.trim()) throw new Error('Text required.');
          canvasMove.model.setEnabled(false);
          if (annotation.tool !== 'select') annotation.selectTool('select');
          for (let attempt = 0; attempt < 40; attempt++) {
            const layer = canvasMove.frameRef.current?.querySelector<HTMLElement>(`[data-testid="pdf-selectable-page"][data-page-index="${page - 1}"]`);
            if (layer && selectPdfPhrase(layer, args.text.trim())) {
              if (action === 'viewer.select_text') { previousSelection.current = args.text.trim(); return snapshot(); }
              return highlightSelection(page - 1, typeof args.color === 'string' ? args.color : undefined);
            }
            await new Promise(resolve => window.setTimeout(resolve, 50));
          }
          throw new Error('Text was not found in the viewer.');
        }
        return snapshot();
      }
      if (action === 'viewer.open') {
        if (args.panel === 'outline') { openOutline(); return outlineState(); }
        if (args.panel === 'clips') {
          if (assistantViewer.access === 'sample' || !onBookmarkCaptured) throw new Error('Clips are unavailable for this document.');
          canvasMove.model.setEnabled(false); if (!annotation.toolModel.isClipPanelOpen()) annotation.selectTool('bookmark'); return { opened: true };
        }
        if (typeof args.panel === 'string' && assistantPanels.current.has(args.panel)) {
          if (!await assistantPanels.current.get(args.panel)?.open(args)) throw new Error('Panel unavailable.');
          return { opened: args.panel };
        }
        if (typeof args.panel === 'string' && assistantViewer.openPanel(args.panel, page, current.pageCount, args)) return { opened: args.panel };
        throw new Error('Panel unavailable.');
      }
      if (action === 'viewer.select_tool') {
        if (typeof args.tool !== 'string' || !['select', 'bookmark', 'highlight', 'text', 'pen', 'rectangle', 'circle', 'line', 'arrow'].includes(args.tool)) throw new Error('Unknown annotation tool.');
        if ((assistantViewer.access === 'sample' && args.tool !== 'select') || (readOnly && args.tool !== 'select' && args.tool !== 'bookmark')) throw new Error('Tool unavailable in this reader.');
        canvasMove.model.setEnabled(false);
        if (annotation.toolModel.getTool() !== args.tool) annotation.selectTool(args.tool as AnnotationTool);
        return snapshot();
      }
      if (action === 'viewer.annotation_select' || action === 'viewer.annotation_style' || action === 'viewer.annotation_sync') {
        if (readOnly || assistantViewer.access === 'sample') throw new Error('Annotations cannot be changed in this reader.');
        const active = assistantAnnotation.current;
        if (action === 'viewer.annotation_select') {
          if (args.id === null) { active.setSelectedId(null); return { selected: null }; }
          const selected = active.annotations.find(item => item.id === args.id);
          if (!selected) throw new Error('The annotation was not found.');
          await waitForPage(selected.pageIndex + 1);
          const tool = selected.type === 'ink' ? 'pen' : selected.type;
          if (active.toolModel.getTool() !== tool) active.selectTool(tool);
          active.setSelectedId(selected.id);
          await new Promise<void>(resolve => window.setTimeout(resolve, 0));
          return { selected: selected.id, tool, page: selected.pageIndex + 1 };
        }
        if (action === 'viewer.annotation_sync') {
          if (args.operation === 'retry') { if (active.canRetry) active.retry(); else throw new Error('No failed annotation write to retry.'); }
          else if (args.operation === 'refresh') await active.refresh();
          else throw new Error('Invalid annotation sync operation.');
        } else {
          const patch: Partial<AnnotationStyle> = {};
          if (typeof args.color === 'string') patch.color = args.color;
          if (typeof args.strokeWidth === 'number') patch.strokeWidth = args.strokeWidth;
          if (typeof args.opacity === 'number') patch.opacity = args.opacity;
          if (typeof args.fillColor === 'string' || args.fillColor === null) patch.fillColor = args.fillColor;
          if (typeof args.fillOpacity === 'number') patch.fillOpacity = args.fillOpacity;
          if (active.tool === 'select' || active.tool === 'bookmark') throw new Error('Select an annotation tool before changing its style.');
          active.updateStyle(patch);
        }
        const saved = await active.waitForWrites();
        if (!saved.complete) throw new Error('Annotation changes are not yet confirmed by the server.');
        return { ...saved, style: assistantAnnotation.current.displayedStyle };
      }
      if (action === 'viewer.scroll') {
        const viewport = viewportRef.current;
        if (!viewport) throw new Error('Viewer is not ready.');
        // Fractions of the scrollable distance: 0 is the left or top edge, 1 the right or bottom.
        if (typeof args.x === 'number') viewport.scrollLeft = args.x * (viewport.scrollWidth - viewport.clientWidth);
        if (typeof args.y === 'number') viewport.scrollTop = args.y * (viewport.scrollHeight - viewport.clientHeight);
        return { scrollLeft: Math.round(viewport.scrollLeft), scrollTop: Math.round(viewport.scrollTop) };
      }
      if (action === 'viewer.undo' || action === 'viewer.redo') {
        if (readOnly || assistantViewer.access === 'sample') throw new Error('Annotations cannot be changed in this reader.');
        if (action === 'viewer.undo' && annotation.canUndo) annotation.undo();
        else if (action === 'viewer.redo' && annotation.canRedo) annotation.redo();
        else throw new Error('No matching annotation operation.');
        const saved = await annotation.waitForWrites();
        if (!saved.complete) throw new Error('Annotation changes are not yet confirmed by the server.');
        return { ...snapshot(), annotationWrite: saved };
      }
      if (action === 'viewer.edit_pdf') {
        const operation = args.operation;
        if (!pageEdit || !documentRevision() || pageEdit.model.saving || typeof operation !== 'string' || !['left', 'right', 'delete', 'replace', 'insert-before', 'insert-after'].includes(operation)) throw new Error('PDF edit unavailable.');
        if (operation === 'delete' && current.pageCount <= 1) throw new Error('Cannot delete the last page.');
        let image: File | undefined;
        if (typeof args.imageBase64 === 'string' && typeof args.mimeType === 'string' && /^image\/(png|jpeg|webp)$/.test(args.mimeType)) {
          image = new File([Uint8Array.from(atob(args.imageBase64), char => char.charCodeAt(0))], 'page-image', { type: args.mimeType });
        }
        if (operation === 'replace' && !image) throw new Error('Replacement image required.');
        let saved = false;
        await pageEdit.model.save({ page, pageCount: current.pageCount, operation: operation as PdfPageEditOperation, image },
          (...values) => { saved = true; pageEdit.onSaved(...values); });
        if (!saved) throw new Error(`PDF edit was not saved (${pageEdit.model.error ?? 'unavailable'}).`);
        return { saved: true, revision: documentRevision() };
      }
      if (action === 'viewer.copy') {
        const selected = typeof args.text === 'string' ? args.text : previousSelection.current;
        if (!selected || !navigator.clipboard) throw new Error('No available text or clipboard.');
        await navigator.clipboard.writeText(selected);
        return { copied: selected.length };
      }
      if (action === 'viewer.export') {
        const filename = exportBaseName(assistantViewer.book.filename);
        if (args.format === 'markdown' || args.format === 'json') {
          if (assistantViewer.access && assistantViewer.access !== 'local') throw new Error('Metadata export is unavailable for this document.');
          const bundle = await loadDocumentExportBundle({ ...assistantViewer.book, documentId });
          if (args.format === 'markdown') downloadExportFile(filename + '.md', formatDocumentExportMarkdown(bundle), 'text/markdown;charset=utf-8');
          else downloadExportFile(filename + '.json', JSON.stringify(bundle, null, 2), 'application/json;charset=utf-8');
          return { downloaded: filename };
        }
        if (args.startPage === undefined && args.endPage === undefined) {
          const anchor = document.createElement('a'); anchor.href = originalPdfDownloadUrl(url); anchor.download = assistantViewer.book.filename; anchor.click();
          return { downloadRequested: assistantViewer.book.filename };
        }
        const start = typeof args.startPage === 'number' ? args.startPage : 1, end = typeof args.endPage === 'number' ? args.endPage : current.pageCount;
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > current.pageCount) throw new Error('Invalid page range.');
        const response = await fetch(url, { cache: 'no-cache' });
        if (!response.ok || Number(response.headers.get('content-length')) > PDF_PAGE_EDIT_MAX_BYTES) throw new Error('PDF download unavailable.');
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength > PDF_PAGE_EDIT_MAX_BYTES) throw new Error('PDF is too large for range export.');
        const { PDFDocument } = await import('pdf-lib');
        const input = await PDFDocument.load(bytes), output = await PDFDocument.create();
        if (end > input.getPageCount()) throw new Error('PDF page count changed.');
        for (const selected of await output.copyPages(input, Array.from({ length: end - start + 1 }, (_, index) => start + index - 1))) output.addPage(selected);
        downloadExportFile(filename + `-${start}-${end}.pdf`, new Blob([new Uint8Array(await output.save())], { type: 'application/pdf' }));
        return { downloaded: filename, start, end };
      }
      if (action === 'viewer.read_image' || action === 'viewer.clip_create' || action === 'viewer.clip_recapture') {
        await waitForPage(page);
        const rect = args.rect && typeof args.rect === 'object' ? args.rect as Record<string, unknown> : { x: 0, y: 0, width: 1, height: 1 };
        const { x, y, width, height } = rect;
        if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number' || x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1 || y + height > 1) throw new Error('Invalid capture region.');
        const view = viewportRef.current;
        const shell = view?.querySelector<HTMLElement>(`[data-pdfgpu-page-shell="true"][data-page-index="${page - 1}"]`);
        if (!view || !shell) throw new Error('Page is not rendered.');
        const bounds = shell.getBoundingClientRect(), origin = view.getBoundingClientRect();
        const start = { x: bounds.left - origin.left + bounds.width * x, y: bounds.top - origin.top + bounds.height * y };
        const capturePage = () => controller.captureRegion(start, { x: start.x + bounds.width * width, y: start.y + bounds.height * height }, { minSize: 1 });
        const capture = await capturePage().catch(async error => {
          if ((error as { code?: string }).code !== 'high-resolution-not-ready' || !await waitForCaptureDetail(controller)) throw error;
          return capturePage();
        });
        if (action === 'viewer.read_image') return { imageBase64: capture.imageBase64, mimeType: capture.mimeType, page };
        if (action === 'viewer.clip_recapture') {
          const clip = existingClip;
          if (!clip || !onBookmarkUpdated || assistantViewer.access === 'sample') throw new Error('The clip cannot be updated.');
          await onBookmarkUpdated(clip.id, { capture: { pageIndex: capture.pageIndex, rect: capture.rect, previousRect: clip.rect,
            imageMimeType: capture.mimeType, imageBase64: capture.imageBase64 } });
          return { id: clip.id, page, rect: capture.rect };
        }
        if (!assistantViewer.captureClip) throw new Error('Clip creation unavailable.');
        const patch: UpdateBookmarkRequest = {};
        if (typeof args.borderColor === 'string') patch.borderColor = args.borderColor;
        if (typeof args.fillColor === 'string' || args.fillColor === null) patch.fillColor = args.fillColor;
        if (typeof args.fillOpacity === 'number') patch.fillOpacity = args.fillOpacity;
        if (typeof args.comment === 'string') patch.comment = args.comment;
        const clip = await assistantViewer.captureClip(capture, patch);
        return { id: clip.id, page, rect: capture.rect };
      }
      if (action !== 'viewer.configure') {
        if (assistantViewer.execute) return assistantViewer.execute(action, args, page, current.pageCount, goToPage);
        throw new Error('Unknown viewer action.');
      }
      const background = viewerBackgroundPalette.find(([, color]) => color === (typeof args.background === 'string' ? args.background.toLowerCase() : undefined))?.[1];
      if (args.background !== undefined && !background) throw new Error('Invalid viewer background.');
      if (args.layout === 'single' || args.layout === 'double') changePageLayout(args.layout);
      if (typeof args.coverAlone === 'boolean') selectSpreadCover(args.coverAlone ? 'alone' : 'paired');
      if (typeof args.continuous === 'boolean' && (controller.getState().scrollMode === 'continuous') !== args.continuous) toggleContinuousScroll();
      if (typeof args.zoom === 'number') controller.setZoom(args.zoom / 100);
      if (args.zoomStep === 'in') controller.zoomIn(); else if (args.zoomStep === 'out') controller.zoomOut();
      if (args.fit === 'width') controller.fitWidth(); else if (args.fit === 'height') controller.fitHeight(); else if (args.fit === 'page') controller.fitPage();
      if (typeof args.deskew === 'boolean') controller.setDeskew(args.deskew);
      if (typeof args.fullscreen === 'boolean') {
        if (!assistantViewer.setFullscreen) throw new Error('Fullscreen switching is unavailable.');
        assistantViewer.setFullscreen(args.fullscreen);
      }
      if (args.imagePreset === 'reset') onColorAdjustmentsChange(DEFAULT_COLOR_ADJUSTMENTS);
      if (args.imagePreset === 'night') onColorAdjustmentsChange({ ...DEFAULT_COLOR_ADJUSTMENTS, invert: true, brightness: -0.08, saturation: 0.75 });
      if (args.imagePreset === 'grayscale') onColorAdjustmentsChange({ ...DEFAULT_COLOR_ADJUSTMENTS, saturation: 0 });
      if (args.imagePreset === 'high-contrast') onColorAdjustmentsChange({ ...DEFAULT_COLOR_ADJUSTMENTS, contrast: 1.4 });
      const colors = Object.fromEntries(['invert', 'brightness', 'contrast', 'saturation'].filter(key => key in args).map(key => [key, args[key]]));
      if (Object.keys(colors).length) onColorAdjustmentsChange(colors);
      if (background) viewerBackgroundPreference.select(background);
      if (args.canvas === 'reset') canvasMove.reset(); else if (args.canvas === 'left' || args.canvas === 'right') canvasMove.align(args.canvas);
      if (args.canvas === 'enable' || args.canvas === 'disable') { if (args.canvas === 'enable') annotation.selectTool('select'); canvasMove.model.setEnabled(args.canvas === 'enable'); }
      const viewport = viewportRef.current;
      if (viewport && (typeof args.panX === 'number' || typeof args.panY === 'number')) {
        const position = canvasMove.model.position;
        position.moveTo(typeof args.panX === 'number' ? args.panX * viewport.clientWidth : position.x,
          typeof args.panY === 'number' ? args.panY * viewport.clientHeight : position.y);
      }
      await new Promise<void>(resolve => window.setTimeout(resolve, 0));
      return snapshot();
    } });
    return () => { unregisterHost(); unsubscribeOutline?.(); };
  }, [assistantViewer, folder, filename, source, controller, opening, openingLocked, readOutline, outlineStorage, pageEdit, url, documentId, annotation, canvasMove, readOnly,
    goToPage, openOutline, changePageLayout, selectSpreadCover, toggleContinuousScroll, onColorAdjustmentsChange, onBookmarkCaptured, onBookmarkUpdated, bookmarks, onBookmarkRefresh, outlinePanel, uiHidden, gestureSession, runGestureCommand]);

  const selectAnnotationTool = useCallback((tool: AnnotationTool) => {
    canvasMove.model.setEnabled(false);
    annotation.selectTool(tool);
  }, [canvasMove.model, annotation.selectTool]);
  const canvasDisabled = openingLocked ? !openingImage : state.loadPhase !== 'ready';
  const paletteCanvas = useMemo(() => ({
    enabled: canvasMove.enabled,
    disabled: canvasDisabled,
    onToggle: () => {
      if (!canvasMove.enabled) {
        annotation.selectTool('select');
        activePdfTextSelection()?.selection.removeAllRanges();
      }
      canvasMove.model.setEnabled(!canvasMove.enabled);
    },
    onReset: canvasMove.reset,
    onAlign: canvasMove.align,
  }), [canvasMove, canvasDisabled, annotation.selectTool]);
  const gpuUnavailable = !!initError || (controller !== null && state.backend !== 'webgpu');
  return (
    <Box sx={{ flex: 1, minHeight: 0, display: 'flex', position: 'relative' }}
      data-pdf-preview-state={opening?.status} data-pdf-preview-revision={opening?.revision} data-pdf-preview-shown={opening?.shownPage}
      data-pdf-preview-prefetched={opening?.prefetchedPages.join(',')}>
    <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
      {gpuUnavailable && !uiHidden && (documentActions || pageOcrAction || onDownload) && <ViewerToolbarFrame>
        {onDownload && <ViewerDownloadButton onDownload={onDownload} />}{documentActions?.()}{pageOcrAction?.()}
      </ViewerToolbarFrame>}
      {gpuUnavailable && <Alert severity="error">{t(initError === 'document' ? RSC.documentUnavailable
        : isSecureContext ? RSC.webgpuUnavailable : RSC.webgpuInsecure)}</Alert>}
      {!uiHidden && !gpuUnavailable && <ReaderToolbar controller={controller} startup={openingLocked} page={currentPage} pageCount={pageCount}
        zoom={openingImage && state.fitMode !== 'none' ? previewZoom ?? state.zoom : state.zoom}
        deskew={state.deskew === true} viewMode={state.viewMode} scrollMode={state.scrollMode} spreadPairing={state.spreadPairing}
        colorAdjustments={colorAdjustments} onColorAdjustmentsChange={onColorAdjustmentsChange} outlinePanel={outlinePanel} outlineId={outlineId}
        onOpenOutline={openOutline} onDownload={onDownload} documentActions={readOnly && onBookmarkCaptured ? (page, count) => <>
          {documentActions?.(page, count)}
          <ClipButton toolModel={annotation.toolModel} panelId={clipPanelId} armed={clipArmed}
            disabled={!pageCount || openingLocked} selectTool={annotation.selectTool} />
        </> : documentActions} gestureControl={pageCount ? gestureControl : undefined} pageOcrAction={pageOcrAction}
        previewReady={opening?.status === 'preview' && openingImage?.page === opening.page} scanBook={scanBook}
        goToPage={goToPage} setZoom={setDisplayZoom} stepZoom={stepDisplayZoom} fit={fitDisplay}
        changePageLayout={changePageLayout} selectSpreadCover={selectSpreadCover} toggleContinuousScroll={toggleContinuousScroll}
        registerAssistantPanel={assistantViewer ? registerAssistantPanel : undefined} />}

      <ViewerRenderStatus controller={controller} download={loadSource} progressHost={progressHost} unavailable={gpuUnavailable} startup={openingLocked ? opening?.status : undefined}
        pendingPage={openingImage && openingPage !== openingImage.page ? openingPage : undefined}
        companionPage={openingCompanion}
        retryPage={openingPage} />
      <Box sx={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative', visibility: gpuUnavailable && !openingImage ? 'hidden' : 'visible' }}>
        {uiHidden && <HandGestureButton session={gestureSession} runCommand={runGestureCommand} floating />}
        <ViewerBackground>
          <Box ref={canvasFrameRef} data-testid="viewer-canvas-frame" {...canvasDragHandlers(canvasMove.model, canvasDisabled, canvasMove.beginPan)}
            sx={{ width: '100%', height: '100%', position: 'relative', overflow: 'clip',
              '&[data-canvas-dragging], &[data-canvas-dragging] *': { cursor: 'grabbing' } }}>
            <PositionedCanvas position={canvasMove.model.position} rightInset={PAGE_SCROLLBAR_WIDTH}>
              <Box ref={surfaceRef} data-testid="bookmark-capture-surface" sx={{ width: '100%', height: '100%', minWidth: 0, minHeight: 0, position: 'relative', touchAction, cursor: clipArmed && onBookmarkCaptured ? 'crosshair' : annotation.tool === 'select' ? pan.active ? 'grabbing' : 'grab' : 'default' }} onTouchStart={pageSwipe.touchStart} onTouchEnd={pageSwipe.touchEnd} onTouchCancel={pageSwipe.touchCancel} onMouseDown={annotation.tool === 'select' ? pan.mouseDown : undefined} onPointerDown={annotation.tool === 'bookmark' ? bookmark.pointerDown : annotation.tool === 'select' ? pan.pointerDown : undefined} onPointerMove={annotation.tool === 'bookmark' ? bookmark.pointerMove : annotation.tool === 'select' ? pan.pointerMove : undefined} onPointerUp={annotation.tool === 'bookmark' ? (event) => void bookmark.pointerUp(event) : annotation.tool === 'select' ? pan.pointerUp : undefined} onPointerCancel={annotation.tool === 'bookmark' ? bookmark.cancelCapture : annotation.tool === 'select' ? pan.pointerCancel : undefined} onClickCapture={bookmark.suppressCaptureClick}>
                <Box ref={viewportRef} id={viewportId} dir="ltr" role="region" aria-label="PDF viewer" data-testid="pdfgpu-scroll-area" sx={{
                  width: '100%', height: '100%', overflow: 'auto', scrollbarWidth: 'none', position: 'relative', visibility: openingLocked ? 'hidden' : 'visible',
                  '& [data-pdfgpu-page-shell][data-render-state="idle"]::after': {
                    content: JSON.stringify(t(RSC.loading)), position: 'absolute', inset: 0, display: 'grid', placeItems: 'center',
                    color: '#616161', fontSize: '0.875rem', pointerEvents: 'none',
                  },
                }} />
                {!openingLocked && controller && viewportRef.current && <ViewerLayers controller={controller} viewport={viewportRef.current} pageText={pageText}
                  toolModel={annotation.toolModel} annotations={annotation.annotations} documentId={documentId} tool={annotation.tool} style={annotation.style} selectedId={annotation.selectedId}
                  onSelect={annotation.setSelectedId} onCommit={annotation.commit} bookmarks={bookmarks} recentId={bookmark.recentId} clipTools={clips.tools} />}
                {!openingLocked && !uiHidden && pageEdit && controller && viewportRef.current &&
                  <PageEditLayer controller={controller} viewport={viewportRef.current} painted={opening?.paintedPages} {...pageEdit} />}
                {annotation.tool === 'select' && !canvasMove.enabled && bookmarks.some(item => item.comment) && <ClipCommentLayer surface={surfaceRef} />}
                <BookmarkCapturePreview previewRef={bookmark.capturePreviewRef} />
              </Box>
              {opening && openingImage && <OpeningPageSurface opening={opening} image={openingImage} display={state}
                colors={colorAdjustments} onZoom={setPreviewZoom} previous={previousPage} next={nextPage} />}
            </PositionedCanvas>
            {!uiHidden && canvasMove.enabled && <CanvasMoveSurface />}
            {!openingLocked && controller && pageCount > 0 && <PageScrollbar viewportId={viewportId}
              currentPage={currentPage} pageCount={pageCount} pageStep={state.scrollMode === 'page' && state.viewMode === 'spread' ? 2 : 1}
              onPage={goToPage} bookmarks={bookmarks} annotations={annotation.annotations} commentBook={commentBook}
              revision={pageRevisionFromUrl(url)} scanBook={scanBook} />}
          </Box>
        </ViewerBackground>
        {!uiHidden && !readOnly && <AnnotationControls tool={annotation.tool} toolModel={annotation.toolModel} clipPanelId={clipPanelId} style={annotation.displayedStyle} saveState={annotation.saveState} canUndo={annotation.canUndo} canRedo={annotation.canRedo} canRetry={annotation.canRetry}
          pageSurfaceLocked={openingLocked}
          onToolChange={selectAnnotationTool}
          onStyleChange={annotation.updateStyle} onUndo={annotation.undo} onRedo={annotation.redo} onRetry={annotation.retry} onRefresh={annotation.refresh}
          canvasMove={paletteCanvas} />}
        {!uiHidden && <BookmarkSidebar id={clipPanelId} bookKey={documentId} armed={clipArmed && !openingLocked} toolModel={annotation.toolModel} onRefresh={onBookmarkRefresh} bookmarks={bookmarks} tools={clips.tools} onGoToPage={goToPage} />}
        {floatingPanel?.(goToPage, pageCount, visiblePage ?? currentPage)}
        <ViewerPanelSlot panel={outlinePanel}>{open =>
          <PdfOutlineDialog id={outlineId} bookKey={url} open={open} readOutline={readOutline}
            storage={outlineStorage} comicBook={comicBook} pageCount={pageCount}
            currentPage={open ? currentPage : 1} onSelectPage={goToPage} onClose={outlinePanel.close} />
        }</ViewerPanelSlot>
      </Box>
      {(bookmark.captureBusy || bookmark.captureNotice) && <Box role={bookmark.captureNotice?.error ? undefined : 'status'} sx={{ position: 'fixed', right: 16, bottom: 16, zIndex: 20, px: 1.5, py: 0.75, borderRadius: 1, bgcolor: bookmark.captureNotice?.error ? 'rgba(127,29,29,.95)' : bookmark.captureNotice ? 'rgba(20,83,45,.95)' : 'rgba(30,30,30,.9)', color: 'grey.100', fontSize: 12 }}>
        {bookmark.captureNotice?.error
          ? <DismissibleAlert compact onDismiss={bookmark.dismissCaptureNotice}>{bookmark.captureNotice.message}</DismissibleAlert>
          : bookmark.captureNotice?.message ?? ui("북마크를 저장하는 중입니다…")}
      </Box>}
      {clips.dialog}
    </Box>
    </Box>
  );
});

export default PdfGpuViewer;

const ClipButton = memo(function ClipButton({ toolModel, panelId, armed, disabled, selectTool }: {
  toolModel: ViewerToolModel; panelId: string; armed: boolean; disabled: boolean; selectTool: (tool: AnnotationTool) => void;
}) {
  const { t } = usePdfitI18n();
  const open = useSyncExternalStore(toolModel.subscribe, toolModel.isClipPanelOpen, toolModel.isClipPanelOpen);
  return <ToolbarButton icon={<AttachFileIcon />} caption={t(RSC.clips)} label={t(RSC.clips)}
    aria-pressed={armed} aria-controls={open ? panelId : undefined}
    disabled={disabled} onClick={() => selectTool('bookmark')} />;
});

const ViewerRenderStatus = memo(function ViewerRenderStatus({ controller, download, progressHost, unavailable, startup, pendingPage, companionPage, retryPage }: {
  controller: PdfGpuViewerController | null;
  download?: DocumentLoadSource;
  progressHost: HTMLElement | null;
  unavailable: boolean;
  startup?: ViewerOpeningModel['status'];
  pendingPage?: number;
  companionPage?: number;
  retryPage?: number;
}) {
  const { t } = usePdfitI18n();
  const state = useViewerSnapshot(controller, EMPTY_STATUS, selectStatus);
  const received = useSyncExternalStore(download?.subscribe ?? emptySubscribe, download?.getDownloadProgress ?? emptySnapshot);
  const progress = interpolatePdfGpuDisplayProgress(Math.max(received, state.loadProgress));
  const chunked = useSyncExternalStore(download?.subscribe ?? emptySubscribe, () => !!download?.getChunkProgress());
  const message = pendingPage != null ? t(RSC.startupPreviewPending, { page: pendingPage }) :
    companionPage != null ? t(RSC.startupPreviewCompanion, { page: companionPage }) :
    startup ? t(RSC.startupPreviewLoading) : undefined;
  return <>
    <Box role="status" aria-label="viewer status" sx={{ position: 'absolute', width: '1px', height: '1px', minWidth: '1px', maxWidth: '1px', p: 0, m: '-1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0, opacity: 0 }}>
      Backend: {state.backend} · Quality: {state.renderQuality} · Pages: {state.pageCount ? `${state.activePage ?? 1} / ${state.pageCount}` : '0 / 0'} · {progress}%
    </Box>
    {state.error && <Alert severity="error">{state.error}</Alert>}
    {startup === 'error' ? <Alert severity="error" action={<Box component="button" type="button" onClick={() => {
      const destination = new URL(window.location.href);
      if (retryPage) destination.searchParams.set('page', String(retryPage));
      window.location.replace(destination);
    }}>{t(RSC.retry)}</Box>}>{t(RSC.startupPreviewError)}</Alert> :
      !unavailable && progressHost && createPortal(
        chunked && download ? <ChunkLoadingProgress model={download} /> :
          (startup || state.loading || state.loadPhase === 'rendering') && <>
            {message && <Box role="status" data-testid={pendingPage != null ? 'pdf-startup-requested-page' : undefined}
              title={message} sx={{ fontSize: '0.75rem', maxWidth: '48%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {message}
            </Box>}
            <PdfLoadingProgress inline progress={startup ? Math.min(99, progress) : progress} determinate={received > 0 || state.loadProgressDeterminate} />
          </>, progressHost)}
  </>;
});

function ViewerBackground({ children }: { children: ReactNode }) {
  const { subscribe, getColor } = viewerBackgroundPreference;
  const color = useSyncExternalStore(subscribe, getColor, getColor);
  return <Box style={{ backgroundColor: color }} sx={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', boxSizing: 'border-box', py: 3 }}>
    {children}
  </Box>;
}
