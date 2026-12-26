import { normalizeDetailDpi, type PdfGpuViewerController } from '@pdfgpu/core';

/** Detail tile DPI at 100% zoom on a 1x display. */
export const BASE_DETAIL_DPI = 192;
const CSS_DPI = 96;

/** Detail DPI that keeps a page at one raster pixel per device pixel. */
export function detailDpiForView(zoom: number, pixelRatio: number): number {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;
  return normalizeDetailDpi(Math.max(BASE_DETAIL_DPI, CSS_DPI * scale * ratio));
}

/** Browser device pixel ratio, or 1 when unavailable. */
export function currentDevicePixelRatio(): number {
  const ratio = typeof window === 'undefined' ? 1 : window.devicePixelRatio;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

/** Match the controller's detail DPI to the current zoom and display density. */
export function syncDetailDpi(controller: PdfGpuViewerController, pixelRatio = currentDevicePixelRatio()): boolean {
  const { zoom, detailDpi } = controller.getState();
  const next = detailDpiForView(zoom, pixelRatio);
  if (next === detailDpi) return false;
  controller.setDetailDpi(next);
  return true;
}
