import { memo, useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { submittedPage, submittedZoom } from '../ViewerToolbar/numberInput.js';
import type { ViewerPanel } from '../../model/viewerPanel.js';
import type { PdfGpuColorAdjustments, PdfGpuColorAdjustmentState, PdfGpuViewerController, PdfGpuViewerState } from '@pdfgpu/core';
import type { PageIndicators } from '../ViewerToolbar/pageIndicators.js';
import type { OcrScanBook } from '../../api/ocr.js';
import { lastSpreadLead, type SpreadCover } from '../../viewer/spreadPairing.js';
import { ViewerToolbar, type RenderViewerDocumentActions } from '../ViewerToolbar/index.js';
import type { AssistantPanelRegistrar } from '../../assistantHost.js';

type Props = {
  controller: PdfGpuViewerController | null;
  startup: boolean;
  page: number;
  pageCount: number;
  zoom: number;
  deskew: boolean;
  viewMode: PdfGpuViewerState['viewMode'];
  scrollMode: PdfGpuViewerState['scrollMode'];
  spreadPairing: SpreadCover;
  colorAdjustments: PdfGpuColorAdjustmentState;
  onColorAdjustmentsChange: (adjustments: PdfGpuColorAdjustments) => void;
  outlinePanel: ViewerPanel;
  outlineId: string;
  onOpenOutline: () => void;
  documentActions?: RenderViewerDocumentActions;
  onDownload?: () => void;
  gestureControl?: ReactNode;
  pageOcrAction?: RenderViewerDocumentActions;
  scanBook?: OcrScanBook;
  indicators: PageIndicators;
  goToPage: (page: number) => void;
  setZoom: (zoom: number) => void;
  stepZoom: (direction: -1 | 1) => void;
  fit: (mode: 'width' | 'height' | 'page') => void;
  changePageLayout: (next: 'single' | 'double') => void;
  selectSpreadCover: (next: SpreadCover) => void;
  toggleContinuousScroll: () => void;
  registerAssistantPanel?: AssistantPanelRegistrar;
};

export const ReaderToolbar = memo(function ReaderToolbar({ controller, startup, page, pageCount, zoom, deskew, viewMode, scrollMode, spreadPairing, colorAdjustments,
  onColorAdjustmentsChange, outlinePanel, outlineId, onOpenOutline, documentActions, onDownload, gestureControl, pageOcrAction, scanBook, indicators, goToPage, setZoom, stepZoom, fit,
  changePageLayout, selectSpreadCover, toggleContinuousScroll, registerAssistantPanel }: Props) {
  const zoomValue = String(Math.round(zoom * 100));
  const isSpread = viewMode === 'spread';
  const pageStep = isSpread ? 2 : 1;
  const lastPage = isSpread ? lastSpreadLead(pageCount, spreadPairing) : pageCount;
  const deskewControl = useMemo(() => ({
    enabled: deskew, disabled: startup, onToggle: () => controller?.setDeskew(!deskew),
  }), [controller, deskew, startup]);
  const submitZoom = useCallback((value: string) => {
    const nextZoom = submittedZoom(value, zoomValue);
    if (nextZoom !== null) setZoom(nextZoom);
  }, [setZoom, zoomValue]);
  const startupPage = startup ? page : undefined;
  const submitPage = useCallback((value: string, explicit = false) => {
    const requestedPage = submittedPage(value, explicit, startupPage);
    if (requestedPage !== null) goToPage(requestedPage);
  }, [goToPage, startupPage]);
  const toggleSpreadCover = useCallback(() => selectSpreadCover(spreadPairing === 'alone' ? 'paired' : 'alone'),
    [selectSpreadCover, spreadPairing]);
  const fitWidth = useCallback(() => fit('width'), [fit]);
  const fitHeight = useCallback(() => fit(isSpread ? 'page' : 'height'), [fit, isSpread]);
  const zoomOut = useCallback(() => stepZoom(-1), [stepZoom]);
  const zoomIn = useCallback(() => stepZoom(1), [stepZoom]);
  const currentPage = useRef(page);
  useLayoutEffect(() => { currentPage.current = page; }, [page]);
  const previous = useCallback(() => goToPage(currentPage.current - pageStep), [goToPage, pageStep]);
  const next = useCallback(() => goToPage(currentPage.current + pageStep), [goToPage, pageStep]);
  return <ViewerToolbar
    showBackgroundControl
    registerAssistantPanel={registerAssistantPanel}
    deskew={deskewControl}
    pageLayout={isSpread ? 'double' : 'single'}
    coverAloneSelected={isSpread ? spreadPairing === 'alone' : undefined}
    continuousScroll={scrollMode === 'continuous'}
    zoomInput={zoomValue}
    colorAdjustments={colorAdjustments}
    onDownload={onDownload}
    documentActions={documentActions?.(page, pageCount)}
    gestureControl={gestureControl}
    pageOcrAction={pageOcrAction?.(page, pageCount)}
    scanBook={scanBook} indicators={indicators}
    outlinePanel={outlinePanel}
    outlineDisabled={!pageCount}
    outlineId={outlineId}
    currentPage={page}
    pageInputDisabled={startup && !pageCount}
    pageCount={pageCount}
    previousDisabled={page <= 1}
    nextDisabled={!pageCount || page >= lastPage}
    onPageLayoutChange={changePageLayout}
    onToggleSpreadCover={toggleSpreadCover}
    onToggleContinuousScroll={toggleContinuousScroll}
    onFitWidth={fitWidth}
    onFitHeight={fitHeight}
    onZoomOut={zoomOut}
    onZoomIn={zoomIn}
    onSubmitZoom={submitZoom}
    onColorAdjustmentsChange={onColorAdjustmentsChange}
    onOpenOutline={onOpenOutline}
    onPrevious={previous}
    onNext={next}
    onSubmitPage={submitPage}
    onNavigateToPage={goToPage}
  />;
});
