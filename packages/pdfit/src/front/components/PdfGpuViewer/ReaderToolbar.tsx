import { memo, useEffect, useState, type ReactNode } from 'react';
import type { PdfGpuColorAdjustments, PdfGpuColorAdjustmentState, PdfGpuViewerController, PdfGpuViewerState } from '@pdfgpu/core';
import type { OcrScanBook } from '../../api/ocr.js';
import { lastSpreadLead, type SpreadCover } from '../../viewer/spreadPairing.js';
import { ViewerToolbar, type RenderViewerDocumentActions } from '../ViewerToolbar/index.js';
import type { BookBotModel } from '../book-bot/model.js';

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
  outlineOpen: boolean;
  outlineId: string;
  onOpenOutline: () => void;
  documentActions?: RenderViewerDocumentActions;
  gestureControl?: ReactNode;
  pageOcrAction?: RenderViewerDocumentActions;
  scanBook?: OcrScanBook;
  goToPage: (page: number) => void;
  setZoom: (zoom: number) => void;
  stepZoom: (direction: -1 | 1) => void;
  fit: (mode: 'width' | 'height' | 'page') => void;
  changePageLayout: (next: 'single' | 'double') => void;
  selectSpreadCover: (next: SpreadCover) => void;
  toggleContinuousScroll: () => void;
  botModel?: BookBotModel;
};

export const ReaderToolbar = memo(function ReaderToolbar({ controller, startup, page, pageCount, zoom, deskew, viewMode, scrollMode, spreadPairing, colorAdjustments,
  onColorAdjustmentsChange, outlineOpen, outlineId, onOpenOutline, documentActions, gestureControl, pageOcrAction, scanBook, goToPage, setZoom, stepZoom, fit,
  changePageLayout, selectSpreadCover, toggleContinuousScroll, botModel }: Props) {
  const zoomValue = String(Math.round(zoom * 100));
  const [zoomInput, setZoomInput] = useState(zoomValue);
  const [pageInput, setPageInput] = useState(String(page));
  useEffect(() => setZoomInput(zoomValue), [zoomValue]);
  useEffect(() => setPageInput(String(page)), [page]);

  const isSpread = viewMode === 'spread';
  const pageStep = isSpread ? 2 : 1;
  const lastPage = isSpread ? lastSpreadLead(pageCount, spreadPairing) : pageCount;
  const submitZoom = () => {
    const percentage = Number.parseFloat(zoomInput);
    if (Number.isFinite(percentage) && zoomInput !== zoomValue) setZoom(percentage / 100);
    else setZoomInput(zoomValue);
  };
  const submitPage = (value: string, explicit = false) => {
    const requestedPage = Number.parseInt(value, 10);
    if (Number.isFinite(requestedPage) && (!startup || explicit || requestedPage !== page)) goToPage(requestedPage);
    if (startup || !Number.isFinite(requestedPage)) setPageInput(String(page));
  };
  return <ViewerToolbar
    showBackgroundControl
    botModel={botModel}
    deskew={{ enabled: deskew, disabled: startup, onToggle: () => controller?.setDeskew(!deskew) }}
    pageLayout={isSpread ? 'double' : 'single'}
    coverAloneSelected={isSpread ? spreadPairing === 'alone' : undefined}
    continuousScroll={scrollMode === 'continuous'}
    zoomInput={zoomInput}
    colorAdjustments={colorAdjustments}
    documentActions={documentActions?.(page, pageCount)}
    gestureControl={gestureControl}
    pageOcrAction={pageOcrAction?.(page, startup ? 0 : pageCount)}
    scanBook={scanBook}
    outlineOpen={outlineOpen}
    outlineDisabled={!pageCount}
    outlineId={outlineId}
    pageInput={pageInput}
    pageInputDisabled={startup && !pageCount}
    pageCount={pageCount}
    previousDisabled={page <= 1}
    nextDisabled={!pageCount || page >= lastPage}
    onPageLayoutChange={changePageLayout}
    onToggleSpreadCover={() => selectSpreadCover(spreadPairing === 'alone' ? 'paired' : 'alone')}
    onToggleContinuousScroll={toggleContinuousScroll}
    onFitWidth={() => fit('width')}
    onFitHeight={() => fit(isSpread ? 'page' : 'height')}
    onZoomOut={() => stepZoom(-1)}
    onZoomIn={() => stepZoom(1)}
    onZoomInputChange={setZoomInput}
    onSubmitZoom={submitZoom}
    onColorAdjustmentsChange={onColorAdjustmentsChange}
    onOpenOutline={onOpenOutline}
    onPrevious={() => goToPage(page - pageStep)}
    onNext={() => goToPage(page + pageStep)}
    onPageInputChange={setPageInput}
    onSubmitPage={submitPage}
    onNavigateToPage={goToPage}
  />;
});
