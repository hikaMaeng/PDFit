import { usePdfitI18n } from '../../i18n/usePdfitI18n.js';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { Alert, Box } from '@mui/material';
import {
  DEFAULT_COLOR_ADJUSTMENTS,
  createPdfDocumentEngine,
  createPdfGpuViewer,
  type PdfGpuColorAdjustments,
  type PdfGpuColorAdjustmentState,
  type PdfGpuViewerController,
  type PdfGpuViewerState,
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
import { usePdfAnnotations } from './usePdfAnnotations.js';
import { ViewerToolbarFrame, type RenderViewerDocumentActions } from '../ViewerToolbar/index.js';
import { viewerBackgroundPalette, viewerBackgroundPreference } from '../../model/viewerBackgroundPreference.js';
import { RSC } from './resource.js';
import PdfOutlineDialog from '../PdfViewer/PdfOutlineDialog.js';
import { readPdfOutlineFromUrl } from '../../viewer/readPdfOutlineFromUrl.js';
import type { BookstoreOutlineLookup } from '../../../common/outlines/bookstoreOutline.js';
import type { OutlineReader, PdfOutlineStorage } from '../../viewer/storedOutline.js';
import { BookmarkSidebar } from './BookmarkSidebar.js';
import { BookmarkEditorDialog } from './BookmarkEditorDialog.js';
import { BookmarkCapturePreview } from './BookmarkOverlayLayer.js';
import { usePdfBookmarks } from './usePdfBookmarks.js';
import { AnnotationControls } from './AnnotationControls.js';
import { CanvasMoveSurface, PositionedCanvas } from './CanvasMoveSurface.js';
import { useCanvasMove } from './useCanvasMove.js';
import { usePdfPan } from './usePdfPan.js';
import { ViewerLayers } from './ViewerLayers.js';
import { ReaderToolbar } from './ReaderToolbar.js';
import { HandGestureButton } from '../../viewer/hand-gestures/HandGestureButton.js';
import { HandGestureSession } from '../../viewer/hand-gestures/session.js';
import type { GestureCommand } from '../../model/media-inputs/gestureBindings.js';
import { useViewerSnapshot } from './viewportUpdates.js';
import { PageTextModel } from '../../viewer/text-selection/pageTextModel.js';
import { PageTextSource } from '../../viewer/text-selection/pageTextSource.js';
import { ViewerOpeningModel } from '../../model/viewerOpening.js';
import type { DocumentLoadSource } from '../../viewer/documentLoadSource.js';
import { activePdfTextSelection, selectedPdfText, selectPdfPhrase } from '../../viewer/text-selection/selectionDom.js';
import { forwardPageModeWheel } from '../viewerWheel.js';
import { useNonPassiveWheel } from '../useNonPassiveWheel.js';
import { DEFAULT_VIEWER_ZOOM } from '../PdfViewer/pdfDisplayScale.js';
import { usePageSwipe } from '../usePageSwipe.js';
import { PageEditLayer } from '../page-edit/PageEditLayer.js';
import type { OnPageEditSaved, PageEditModel } from '../page-edit/model.js';
import type { BookBotModel } from '../book-bot/model.js';
import { runPdfDocumentCommand, type ViewerPanelRequest } from '../book-bot/viewerCommands.js';
import type { AnnotationTool } from '../../../common/protocol/annotations/index.js';
import { subscribeBookContentChanges } from '../../model/bookContentEvents.js';
import { pageRevisionFromUrl } from '../../api/pageRevision.js';
import {
  nextSpreadToggleMemory,
  readSpreadCoverPreference,
  spreadToggleTarget,
  writeSpreadCoverPreference,
  type SpreadCover,
  type SpreadToggleMemory,
} from '../../viewer/spreadPairing.js';

// see docs/internals.md#webgpu-viewer-contract

type Props = {
  url: string;
  readOnly?: boolean;
  loadSource?: DocumentLoadSource;
  previewRevision?: string;
  onPreviewConflict?: () => void;
  documentId?: string;
  pageEdit?: { model: PageEditModel; onSaved: OnPageEditSaved };
  botViewer?: { model: BookBotModel; folder: string; filename: string;
    openPanel(panel: string, page: number, pageCount: number, args: ViewerPanelRequest): boolean };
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
  pageOcrAction?: RenderViewerDocumentActions;
  floatingPanel?: (onPage: (page: number) => void, pageCount: number, currentPage: number) => ReactNode;
  scanBook?: import('../../api/ocr.js').OcrScanBook;
  bookmarks?: BookmarkRecord[];
  onBookmarkCaptured?: (capture: PdfGpuCaptureResult) => Promise<BookmarkRecord | void>;
  onBookmarkUpdated?: (id: string, request: UpdateBookmarkRequest) => Promise<void>;
  onBookmarkDeleted?: (id: string) => Promise<void>;
  onBookmarkRefresh?: () => void | Promise<unknown>;
  /** Stored table of contents for this book. Without it the outline is read from the PDF each time and not stored. */
  outlineStorage?: PdfOutlineStorage | null;
  comicBook?: { folder: string; filename: string; driveFileId?: string };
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
  loadSource,
  previewRevision,
  onPreviewConflict,
  documentId = url,
  pageEdit,
  botViewer,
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
  readOnly = false,
  pageOcrAction,
  floatingPanel,
  scanBook,
  bookmarks = NO_BOOKMARKS,
  onBookmarkCaptured,
  onBookmarkUpdated,
  onBookmarkDeleted,
  onBookmarkRefresh,
  outlineStorage,
  comicBook,
  outlineLookup,
}: Props) {
  const { t, ui } = usePdfitI18n();
  const viewportRef = useRef<HTMLDivElement>(null);
  const [controller, setController] = useState<PdfGpuViewerController | null>(null);
  const canvasMove = useCanvasMove(documentId, controller, viewportRef, uiHidden);
  const annotation = usePdfAnnotations(documentId, url, !readOnly);
  const pageText = useMemo(() => new PageTextModel(), [url]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const openOutline = useCallback(() => setOutlineOpen(true), []);
  const closeOutline = useCallback(() => setOutlineOpen(false), []);
  const outlineId = useId();
  const readOutline = useCallback<OutlineReader>((signal, observer, imported) => (
    readPdfOutlineFromUrl(url, outlineLookup, signal, observer, imported)
  ), [url, outlineLookup]);
  const clipPanelId = useId();
  const clipArmed = annotation.tool === 'bookmark';
  const bookmark = usePdfBookmarks({ enabled: clipArmed, controller, bookmarks, onCaptured: onBookmarkCaptured, onSelectionFinished: annotation.finishClipSelection, onUpdated: onBookmarkUpdated, onDeleted: onBookmarkDeleted });
  const pan = usePdfPan(viewportRef, annotation.tool === 'select', () => {
    annotation.setSelectedId(null);
    activePdfTextSelection()?.selection.removeAllRanges();
  });
  // Wheel on the surface around the core viewport: page modes forward it to the viewport,
  // continuous scroll pans with the select tool. Non-passive so both can call preventDefault.
  const surfaceWheelRef = useNonPassiveWheel<HTMLDivElement>((event) => {
    if (controller?.getState().scrollMode === 'page') forwardPageModeWheel(event, viewportRef.current, true);
    else if (annotation.tool === 'select') pan.wheel(event);
  });
  const canvasFrameRef = useCallback((element: HTMLDivElement | null) => {
    canvasMove.frameRef.current = element;
    surfaceWheelRef(element);
  }, [canvasMove.frameRef, surfaceWheelRef]);
  const [initError, setInitError] = useState(false);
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
  const openingLocked = opening?.locked ?? false;
  const fullUiRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (fullUiRef.current) fullUiRef.current.inert = openingLocked; }, [openingLocked]);
  const openingPage = opening?.page;
  const latestOpeningInput = useRef({ initialPage, initialScrollTop, onPreviewConflict });
  latestOpeningInput.current = { initialPage, initialScrollTop, onPreviewConflict };
  const activePage = state.activePage;
  const currentPage = activePage ?? 1;
  const goToPage = useCallback((page: number) => {
    if (opening?.locked) { opening.navigate(page); return; }
    if (!controller) return;
    const current = controller.getState();
    const mode = viewerModeFromParts(current.scrollMode, current.viewMode);
    const target = normalizeViewerPage(page, current.pageCount, mode, current.spreadPairing);
    controller.scrollToPage(target - 1);
  }, [controller, opening]);
  const gestureSession = useMemo(() => new HandGestureSession(), [documentId, controller]);
  useEffect(() => () => gestureSession.stop(), [gestureSession]);
  const runGestureCommand = useCallback((command: Exclude<GestureCommand, 'none'>) => {
    if (!controller) return;
    const current = controller.getState();
    if (!current.pageCount || current.activePage == null) return;
    const step = current.viewMode === 'spread' ? 2 : 1;
    switch (command) {
      case 'nextPage': return goToPage(current.activePage + step);
      case 'previousPage': return goToPage(current.activePage - step);
      case 'firstPage': return goToPage(1);
      case 'lastPage': return goToPage(current.pageCount);
      case 'zoomIn': return controller.zoomIn();
      case 'zoomOut': return controller.zoomOut();
      case 'fitWidth': return controller.fitWidth();
      case 'fitHeight': return current.viewMode === 'spread' ? controller.fitPage() : controller.fitHeight();
    }
  }, [controller, goToPage]);
  const gestureControl = useMemo(() => <HandGestureButton session={gestureSession} runCommand={runGestureCommand} />,
    [gestureSession, runGestureCommand]);
  // A pairing switch lands on the new row containing the current page; switching straight
  // back returns to the page the reader switched from (see spreadPairing.ts).
  const spreadToggleMemoryRef = useRef<SpreadToggleMemory>(null);
  useEffect(() => { spreadToggleMemoryRef.current = null; }, [controller]);
  const selectSpreadCover = useCallback((next: SpreadCover) => {
    if (!controller) return;
    const current = controller.getState();
    const page = current.activePage ?? 1;
    const target = spreadToggleTarget(spreadToggleMemoryRef.current, page);
    spreadToggleMemoryRef.current = nextSpreadToggleMemory(spreadToggleMemoryRef.current, page, current.pageCount, next);
    writeSpreadCoverPreference(next);
    controller.setSpreadPairing(next);
    if (target !== page) controller.scrollToPage(target - 1);
  }, [controller]);
  const pageSwipe = usePageSwipe(
    viewportRef,
    state.scrollMode === 'page' && annotation.tool === 'select',
    () => goToPage(currentPage - (state.viewMode === 'spread' ? 2 : 1)),
    () => goToPage(currentPage + (state.viewMode === 'spread' ? 2 : 1)),
    state.fitMode === 'page' || state.fitMode === 'height',
  );

  useEffect(() => {
    const download = new AbortController();
    loadSource?.clear();
    let cancelled = false;
    let nextController: PdfGpuViewerController | null = null;
    let stopPageText: (() => void) | undefined;
    let stopFrames: (() => void) | undefined;
    let coverFrame = 0;
    let frameDeadline: ReturnType<typeof setTimeout> | undefined;
    const conflict = () => latestOpeningInput.current.onPreviewConflict?.();
    const previewGate = opening?.start(latestOpeningInput.current.initialPage ?? 1, conflict);
    const previous = previousView.current;
    const restored = previous?.documentId === documentId && previous.url !== url ? previous.state : null;

    const initialize = async () => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      if (!('gpu' in navigator) || !navigator.gpu) {
        setInitError(true);
        opening?.fail();
        return;
      }

      try {
        // Use the four raster slots described in docs/internals.md#webgpu-viewer-contract.
        const provider = await createPdfDocumentEngine({ poolSize: 4 });
        if (cancelled) {
          await provider.dispose();
          return;
        }
        loadSource?.observeOpen(provider, url, download.signal);
        nextController = await createPdfGpuViewer({
          container: viewport,
          provider,
          providerKind: 'in-memory',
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

        if (cancelled) {
          nextController.dispose();
          return;
        }
        if (nextController.getState().backend !== 'webgpu') {
          nextController.dispose();
          nextController = null;
          setInitError(true);
          opening?.fail();
          return;
        }

        setInitError(false);
        setController(nextController);
        const live = nextController;
        const connectText = () => {
          const source = new PageTextSource(url, provider);
          const disconnect = pageText.connect(source.read);
          stopPageText = () => { disconnect(); source.dispose(); };
        };
        if (opening) {
          stopFrames = live.subscribePresentedFrame(frame => {
            if (!opening.locked || opening.status === 'error') return;
            const view = live.getState();
            const mode = viewerModeFromParts(view.scrollMode, view.viewMode);
            const destination = Math.min(opening.page, view.pageCount);
            const lead = normalizeViewerPage(destination, view.pageCount, mode, view.spreadPairing);
            const mate = lead < view.pageCount &&
              normalizeViewerPage(lead + 1, view.pageCount, mode, view.spreadPairing) === lead
              ? lead + 1 : lead;
            if (frame.activePage !== lead || !frame.paintedPageIndices.includes(lead - 1) ||
                !frame.paintedPageIndices.includes(mate - 1)) return;
            cancelAnimationFrame(coverFrame);
            const requested = opening.page;
            coverFrame = requestAnimationFrame(() => {
              if (cancelled || !opening.locked || opening.status === 'error' || opening.page !== requested ||
                  live.getState().activePage !== frame.activePage) return;
              clearTimeout(frameDeadline);
              const input = latestOpeningInput.current;
              initialViewAppliedRef.current = { controller: live, page: input.initialPage, scrollTop: input.initialScrollTop };
              connectText();
              opening.complete();
              stopFrames?.();
            });
          });
          await previewGate;
        }
        if (cancelled) return;
        await live.load(url, opening ? { initialPage: opening.page } : undefined);
        if (opening && !cancelled && opening.locked) {
          if (restored?.deskew) live.setDeskew(true);
          live.scrollToPage(opening.page - 1);
          frameDeadline = setTimeout(() => { if (opening.locked) opening.fail(); }, 10000);
          return;
        }
        if (cancelled) return;
        if (restored?.deskew) nextController.setDeskew(true);
        const textSource = new PageTextSource(url, provider);
        const disconnectText = pageText.connect(textSource.read);
        stopPageText = () => {
          disconnectText();
          textSource.dispose();
        };
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : 'WebGPU PDF viewer initialization failed';
        if ((error as { status?: number })?.status === 409) {
          opening?.cancel();
          conflict();
        }
        opening?.fail();
        console.error('[pdfit] PDFGPU viewer unavailable', { message, documentUrl: url });
        nextController?.dispose();
        nextController = null;
        setController(null);
        setInitError(true);
      }
    };

    void initialize();
    return () => {
      cancelled = true;
      cancelAnimationFrame(coverFrame);
      clearTimeout(frameDeadline);
      stopFrames?.();
      opening?.cancel();
      download.abort();
      stopPageText?.();
      const view = nextController?.getState();
      if (view?.loadPhase === 'ready') previousView.current = { documentId, url, state: view };
      nextController?.dispose();
      setController(null);
    };
  }, [documentId, initialFitMode, initialScale, initialViewMode, loadSource, opening, pageText, url]);

  useLayoutEffect(() => {
    if (opening?.locked && initialPage != null) opening.navigate(initialPage);
  }, [initialPage, opening]);

  useLayoutEffect(() => {
    if (openingLocked && controller && state.pageCount && openingPage != null) controller.scrollToPage(openingPage - 1);
  }, [controller, openingLocked, openingPage, state.pageCount]);

  useEffect(() => {
    if (!openingLocked && activePage !== undefined) onPageChange?.(activePage);
  }, [activePage, onPageChange, openingLocked]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (openingLocked || !controller || !viewport || !onStateChange) return;
    let last: Omit<ViewerStatePayload, 'uiHidden'> | undefined;
    const report = () => {
      const snapshot = controller.getState();
      if (!snapshot.activePage) return;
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
    report();
    return () => { unsubscribeState(); unsubscribeViewport(); };
  }, [controller, inverted, onStateChange, openingLocked]);

  useEffect(() => {
    // @pdfgpu/core >= 0.1.10 binds the same paging keys on its focused viewport and calls
    // preventDefault when it navigates. This window listener covers focus outside the
    // viewport only; handling an already-consumed event would page twice.
    const handleKey = (event: KeyboardEvent) => {
      if (openingLocked) return;
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      const editable = !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (!controller || !state.pageCount || editable) return;
      const transition = reduceViewerInteraction(
        createViewerInteractionState({
          page: currentPage,
          pageCount: state.pageCount,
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
  }, [controller, currentPage, goToPage, openingLocked, state.pageCount, state.scrollMode, state.spreadPairing, state.viewMode]);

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

  const changePageLayout = useCallback((next: 'single' | 'double') => {
    if (!controller) return;
    const current = controller.getState();
    const layout = next === 'double' ? 'spread' : 'single';
    if (layout === current.viewMode) return;
    const page = current.activePage ?? 1;
    const fit = next === 'double'
      ? current.fitMode === 'height' || current.fitMode === 'page' ? 'page' : 'width'
      : current.fitMode === 'page' ? 'height' : current.fitMode;
    controller.setViewMode(layout, fit);
    controller.scrollToPage(page - 1);
  }, [controller]);

  const toggleContinuousScroll = useCallback(() => {
    if (!controller) return;
    const current = controller.getState();
    const page = current.activePage ?? 1;
    controller.setScrollMode(current.scrollMode === 'continuous' ? 'page' : 'continuous');
    controller.scrollToPage(page - 1);
  }, [controller]);

  const previousSelection = useRef('');
  useEffect(() => {
    previousSelection.current = '';
    if (!botViewer) return;
    const remember = () => {
      const active = activePdfTextSelection();
      if (active?.layer instanceof HTMLElement && canvasMove.frameRef.current?.contains(active.layer)) {
        previousSelection.current = selectedPdfText(active.layer).slice(0, 32_000);
      }
    };
    document.addEventListener('selectionchange', remember);
    return () => document.removeEventListener('selectionchange', remember);
  }, [documentId, botViewer?.model, canvasMove.frameRef]);

  useEffect(() => botViewer && subscribeBookContentChanges(botViewer, kind => {
    if (kind === 'annotation') annotation.refresh();
  }), [botViewer?.folder, botViewer?.filename, annotation.refresh]);

  useLayoutEffect(() => {
    if (openingLocked || !botViewer || !controller) return;
    return botViewer.model.connectViewer({
      snapshot() {
        const current = controller.getState();
        return { selectedText: previousSelection.current || undefined, viewer: {
          page: current.activePage ?? 1, pageCount: current.pageCount, zoom: Math.round(current.zoom * 100), fit: current.fitMode,
          layout: current.viewMode === 'spread' ? 'double' : 'single', continuous: current.scrollMode === 'continuous',
          coverAlone: current.spreadPairing === 'alone', deskew: current.deskew === true,
          background: viewerBackgroundPreference.getColor(), canvas: canvasMove.model.isEnabled(), tool: annotation.tool,
          canUndo: annotation.canUndo, canRedo: annotation.canRedo, ...current.colorAdjustments,
        } };
      },
      async execute(operation, input) {
        const current = controller.getState();
        if (input.revision !== (pageEdit?.model.getDocumentRevision() ?? pageRevisionFromUrl(url)) ||
          (current.loadPhase !== 'ready' && current.loadPhase !== 'rendering') || current.pageCount < 1) return false;
        if (operation.domain === 'pdf_document') return runPdfDocumentCommand(operation, input, {
          url, documentId, folder: botViewer.folder, filename: botViewer.filename, pageCount: current.pageCount, pageEdit,
        });
        const { action, args } = operation;
        if (action === 'navigate' || action === 'select_text') {
          const expected = normalizeViewerPage(args.page as number, current.pageCount,
            viewerModeFromParts(current.scrollMode, current.viewMode), current.spreadPairing);
          if (action === 'select_text') {
            canvasMove.model.setEnabled(false);
            if (annotation.tool !== 'select') annotation.selectTool('select');
          }
          previousSelection.current = '';
          goToPage(args.page as number);
          for (let attempt = 0; attempt < 40; attempt++) {
            if (controller.getState().activePage === expected) {
              if (action === 'navigate') return true;
              const page = canvasMove.frameRef.current?.querySelector<HTMLElement>(`[data-testid="pdf-selectable-page"][data-page-index="${(args.page as number) - 1}"]`);
              if (page) {
                const phrase = (args.text as string).trim();
                if (!selectPdfPhrase(page, phrase)) return false;
                previousSelection.current = phrase;
                return true;
              }
            }
            await new Promise(resolve => window.setTimeout(resolve, 50));
          }
          return false;
        }
        if (action === 'new_chat') return botViewer.model.runConversationCommand(url, 'new');
        if (action === 'open') {
          const panel = args.panel as string;
          if (panel === 'outline') { openOutline(); return true; }
          if (panel === 'clips') {
            if (!annotation.clipPanelOpen) annotation.selectTool('bookmark');
            return true;
          }
          if (panel === 'index' || panel === 'search') return botViewer.model.openPanel(panel, args);
          if (panel === 'chat_history' || panel === 'chat') return botViewer.model.runConversationCommand(url, panel, args.sessionId as string | undefined);
          return botViewer.openPanel(panel, args.page as number | undefined ?? current.activePage ?? 1, current.pageCount, args);
        }
        if (action === 'undo' && annotation.canUndo) { annotation.undo(); return true; }
        if (action === 'redo' && annotation.canRedo) { annotation.redo(); return true; }
        if (action === 'select_tool') {
          canvasMove.model.setEnabled(false);
          if (annotation.tool !== args.tool) annotation.selectTool(args.tool as AnnotationTool);
          return true;
        }
        if (action !== 'configure') return false;
        const background = viewerBackgroundPalette.find(([, color]) => color === (args.background as string | undefined)?.toLowerCase())?.[1];
        if (args.background !== undefined && !background) return false;
        if (args.layout) changePageLayout(args.layout as 'single' | 'double');
        if (typeof args.coverAlone === 'boolean') selectSpreadCover(args.coverAlone ? 'alone' : 'paired');
        if (typeof args.continuous === 'boolean' && (controller.getState().scrollMode === 'continuous') !== args.continuous) toggleContinuousScroll();
        if (typeof args.zoom === 'number') controller.setZoom(args.zoom / 100);
        if (args.zoomStep === 'in') controller.zoomIn();
        if (args.zoomStep === 'out') controller.zoomOut();
        if (args.fit === 'width') controller.fitWidth();
        if (args.fit === 'height') controller.fitHeight();
        if (args.fit === 'page') controller.fitPage();
        if (typeof args.deskew === 'boolean') controller.setDeskew(args.deskew);
        const colors = Object.fromEntries(['invert', 'brightness', 'contrast', 'saturation'].filter(key => key in args).map(key => [key, args[key]]));
        if (Object.keys(colors).length) onColorAdjustmentsChange(colors);
        if (background) viewerBackgroundPreference.select(background);
        if (args.canvas === 'reset') canvasMove.reset();
        if (args.canvas === 'left' || args.canvas === 'right') canvasMove.align(args.canvas);
        if (args.canvas === 'enable' || args.canvas === 'disable') {
          if (args.canvas === 'enable') annotation.selectTool('select');
          canvasMove.model.setEnabled(args.canvas === 'enable');
        }
        const viewport = viewportRef.current;
        if (viewport && (typeof args.panX === 'number' || typeof args.panY === 'number')) {
          const position = canvasMove.model.position;
          position.moveTo(typeof args.panX === 'number' ? args.panX * viewport.clientWidth : position.x,
            typeof args.panY === 'number' ? args.panY * viewport.clientHeight : position.y);
        }
        return true;
      },
    });
  }, [annotation, botViewer, canvasMove, changePageLayout, controller, documentId, goToPage, onColorAdjustmentsChange, openingLocked,
    openOutline, pageEdit, selectSpreadCover, toggleContinuousScroll, url]);

  const gpuUnavailable = initError || (controller !== null && state.backend !== 'webgpu');
  return (
    <Box sx={{ flex: 1, minHeight: 0, display: 'flex', position: 'relative' }}
      data-pdf-preview-state={opening?.status} data-pdf-preview-revision={opening?.revision} data-pdf-preview-shown={opening?.shownPage}
      data-pdf-preview-prefetched={opening?.prefetchedPages.join(',')}>
    <Box ref={fullUiRef} sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
      {gpuUnavailable && !uiHidden && (documentActions || pageOcrAction) && <ViewerToolbarFrame>
        {documentActions?.()}{pageOcrAction?.()}
      </ViewerToolbarFrame>}
      {gpuUnavailable && <Alert severity="error">{t(isSecureContext ? RSC.webgpuUnavailable : RSC.webgpuInsecure)}</Alert>}
      {!uiHidden && !gpuUnavailable && <ReaderToolbar controller={controller} page={currentPage} pageCount={state.pageCount} zoom={state.zoom}
        deskew={state.deskew === true} viewMode={state.viewMode} scrollMode={state.scrollMode} spreadPairing={state.spreadPairing}
        colorAdjustments={colorAdjustments} onColorAdjustmentsChange={onColorAdjustmentsChange} outlineOpen={outlineOpen} outlineId={outlineId}
        onOpenOutline={openOutline} documentActions={documentActions} gestureControl={state.pageCount ? gestureControl : undefined} pageOcrAction={pageOcrAction} scanBook={scanBook} goToPage={goToPage}
        changePageLayout={changePageLayout} selectSpreadCover={selectSpreadCover} toggleContinuousScroll={toggleContinuousScroll} botModel={botViewer?.model} />}

      <ViewerRenderStatus controller={controller} unavailable={gpuUnavailable} />
      <Box sx={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative', visibility: gpuUnavailable ? 'hidden' : 'visible' }}>
        {uiHidden && <HandGestureButton session={gestureSession} runCommand={runGestureCommand} floating />}
        <ViewerBackground>
          <Box ref={canvasFrameRef} data-testid="viewer-canvas-frame" sx={{ width: '100%', height: '100%', position: 'relative', overflow: 'clip' }}>
            <PositionedCanvas position={canvasMove.model.position}>
              <Box data-testid="bookmark-capture-surface" sx={{ width: '100%', height: '100%', minWidth: 0, minHeight: 0, position: 'relative', touchAction: clipArmed || (state.scrollMode === 'page' && (state.fitMode === 'page' || state.fitMode === 'height')) ? 'none' : 'auto', cursor: clipArmed && onBookmarkCaptured ? 'crosshair' : annotation.tool === 'select' ? pan.active ? 'grabbing' : 'grab' : 'default' }} onTouchStart={pageSwipe.touchStart} onTouchEnd={pageSwipe.touchEnd} onTouchCancel={pageSwipe.touchCancel} onPointerDown={annotation.tool === 'bookmark' ? bookmark.pointerDown : annotation.tool === 'select' ? pan.pointerDown : undefined} onPointerMove={annotation.tool === 'bookmark' ? bookmark.pointerMove : annotation.tool === 'select' ? pan.pointerMove : undefined} onPointerUp={annotation.tool === 'bookmark' ? (event) => void bookmark.pointerUp(event) : annotation.tool === 'select' ? pan.pointerUp : undefined} onPointerCancel={annotation.tool === 'bookmark' ? bookmark.cancelCapture : annotation.tool === 'select' ? pan.pointerCancel : undefined} onClickCapture={bookmark.suppressCaptureClick}>
                <Box ref={viewportRef} dir="ltr" role="region" aria-label="PDF viewer" data-testid="pdfgpu-scroll-area" sx={{ width: '100%', height: '100%', overflow: 'auto', scrollbarGutter: 'stable', position: 'relative' }} />
                {!openingLocked && controller && viewportRef.current && <ViewerLayers controller={controller} viewport={viewportRef.current} pageText={pageText}
                  annotations={annotation.annotations} documentId={documentId} tool={annotation.tool} style={annotation.style} selectedId={annotation.selectedId}
                  onSelect={annotation.setSelectedId} onCommit={annotation.commit} bookmarks={bookmarks} recentId={bookmark.recentId} deletingId={bookmark.deletingId} onDelete={bookmark.deleteItem} />}
                {!openingLocked && !uiHidden && pageEdit && controller && viewportRef.current &&
                  <PageEditLayer controller={controller} viewport={viewportRef.current} {...pageEdit} />}
                <BookmarkCapturePreview previewRef={bookmark.capturePreviewRef} />
              </Box>
            </PositionedCanvas>
            {!uiHidden && canvasMove.enabled && <CanvasMoveSurface model={canvasMove.model} />}
          </Box>
        </ViewerBackground>
        {!uiHidden && !readOnly && <AnnotationControls tool={annotation.tool} clipPanelOpen={annotation.clipPanelOpen} clipPanelId={clipPanelId} style={annotation.displayedStyle} saveState={annotation.saveState} canUndo={annotation.canUndo} canRedo={annotation.canRedo} canRetry={annotation.canRetry}
          onToolChange={(tool) => {
            canvasMove.model.setEnabled(false);
            annotation.selectTool(tool);
          }}
          onStyleChange={annotation.updateStyle} onUndo={annotation.undo} onRedo={annotation.redo} onRetry={annotation.retry} onRefresh={annotation.refresh}
          canvasMove={{
            enabled: canvasMove.enabled,
            disabled: state.loadPhase !== 'ready',
            onToggle: () => {
              if (!canvasMove.enabled) {
                annotation.selectTool('select');
                activePdfTextSelection()?.selection.removeAllRanges();
              }
              canvasMove.model.setEnabled(!canvasMove.enabled);
            },
            onReset: canvasMove.reset,
            onAlign: canvasMove.align,
          }} />}
        {!uiHidden && annotation.clipPanelOpen && <BookmarkSidebar id={clipPanelId} armed={clipArmed} onClose={annotation.closeClipPanel} onRefresh={onBookmarkRefresh} bookmarks={bookmarks} recentId={bookmark.recentId} deletingId={bookmark.deletingId} onEdit={bookmark.openEditor} onDelete={bookmark.deleteItem} onGoToPage={goToPage} />}
        {!openingLocked && floatingPanel?.(goToPage, state.pageCount, currentPage)}
        <PdfOutlineDialog id={outlineId} bookKey={url} open={outlineOpen} readOutline={readOutline}
          storage={outlineStorage} comicBook={comicBook} pageCount={state.pageCount} currentPage={currentPage}
          onSelectPage={goToPage} onClose={closeOutline} />
      </Box>
      {(bookmark.captureBusy || bookmark.captureNotice) && <Box role={bookmark.captureNotice?.error ? 'alert' : 'status'} sx={{ position: 'fixed', right: 16, bottom: 16, zIndex: 20, px: 1.5, py: 0.75, borderRadius: 1, bgcolor: bookmark.captureNotice?.error ? 'rgba(127,29,29,.95)' : bookmark.captureNotice ? 'rgba(20,83,45,.95)' : 'rgba(30,30,30,.9)', color: 'grey.100', fontSize: 12 }}>{bookmark.captureNotice?.message ?? ui("북마크를 저장하는 중입니다…")}</Box>}
      <BookmarkEditorDialog bookmark={bookmark.editing} draft={bookmark.draft} onDraftChange={bookmark.patchDraft} onClose={bookmark.closeEditor} onRefresh={onBookmarkRefresh} onSave={() => void bookmark.saveEditor()} />
    </Box>
    {openingLocked && opening && <Box data-testid="pdf-startup-preview" sx={{ position: 'absolute', inset: 0,
      zIndex: 2, display: 'flex', flexDirection: 'column', backgroundColor: 'background.default' }}>
      <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, py: 1, flexShrink: 0 }}>
        {opening.status === 'error' ? t(RSC.startupPreviewError) : t(RSC.startupPreviewLoading)}
        {opening.image && opening.status === 'preview' && <>
          <Box component="button" type="button" aria-label={t(RSC.startupPreviousPage)}
            disabled={opening.page <= 1} onClick={() => opening.navigate(opening.page - 1)}>‹</Box>
          <Box component="input" type="number" min={1} max={opening.image.pageCount} step={1}
            key={opening.page} defaultValue={opening.page} aria-label={t(RSC.startupPageNumber)}
            onKeyDown={(event) => { if (event.key === 'Enter') opening.navigate(Number(event.currentTarget.value)); }}
            sx={{ width: '5ch' }} />
          <Box component="span">/ {opening.image.pageCount}</Box>
          <Box component="button" type="button" aria-label={t(RSC.startupNextPage)}
            disabled={opening.page >= opening.image.pageCount} onClick={() => opening.navigate(opening.page + 1)}>›</Box>
          {opening.image.page !== opening.page && <Box component="span" data-testid="pdf-startup-requested-page">
            {t(RSC.startupPreviewPending, { page: opening.page })}
          </Box>}
        </>}
        {opening.status === 'error' && <Box component="button" type="button" onClick={() => {
          const destination = new URL(window.location.href);
          destination.searchParams.set('page', String(opening.page));
          window.location.replace(destination);
        }}>{t(RSC.retry)}</Box>}
      </Box>
      {opening.image && <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', justifyContent: 'center' }}>
        <Box component="img" aria-label={t(RSC.startupPreviewLabel)} data-page={opening.image.page}
          onLoad={(event) => {
            const displayed = Number(event.currentTarget.dataset.page);
            requestAnimationFrame(() => opening.markImagePainted(displayed));
          }}
          src={opening.image.imageUrl} alt="" sx={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }} />
      </Box>}
    </Box>}
    </Box>
  );
});

export default PdfGpuViewer;

const ViewerRenderStatus = memo(function ViewerRenderStatus({ controller, unavailable }: { controller: PdfGpuViewerController | null; unavailable: boolean }) {
  const state = useViewerSnapshot(controller, EMPTY_STATUS, selectStatus);
  const progress = interpolatePdfGpuDisplayProgress(state.loadProgress);
  return <>
    <Box role="status" aria-label="viewer status" sx={{ position: 'absolute', width: '1px', height: '1px', minWidth: '1px', maxWidth: '1px', p: 0, m: '-1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0, opacity: 0 }}>
      Backend: {state.backend} · Quality: {state.renderQuality} · Pages: {state.pageCount ? `${state.activePage ?? 1} / ${state.pageCount}` : '0 / 0'} · {progress}%
    </Box>
    {state.error && <Alert severity="error">{state.error}</Alert>}
    {!unavailable && (state.loading || state.loadPhase === 'rendering') && <PdfLoadingProgress progress={progress} determinate={state.loadProgressDeterminate} />}
  </>;
});

function ViewerBackground({ children }: { children: ReactNode }) {
  const { subscribe, getColor } = viewerBackgroundPreference;
  const color = useSyncExternalStore(subscribe, getColor, getColor);
  return <Box style={{ backgroundColor: color }} sx={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', boxSizing: 'border-box', py: 3 }}>
    {children}
  </Box>;
}
