import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_COLOR_ADJUSTMENTS,
  createViewerInteractionState,
  normalizeDetailDpi,
  reduceViewerInteraction,
  viewerModeParts
} from '@pdfgpu/core';
import { ViewerSessionModel } from '../dist/front/viewer/sessionModel.js';
import { interpolatePdfGpuDisplayProgress } from '../dist/front/components/PdfGpuViewer/loadingProgress.js';

describe('PDFit pdfgpu artifact integration', () => {
  it('loads the pinned public core API', () => {
    assert.equal(normalizeDetailDpi(193), 192);
    assert.deepEqual(viewerModeParts('double'), { scrollMode: 'page', viewMode: 'spread' });
  });

  it('waits 100ms for detail on open and after the last page movement', async () => {
    const entry = fileURLToPath(import.meta.resolve('@pdfgpu/core'));
    const { ProgressiveRasterScheduler } = await import(pathToFileURL(join(dirname(entry), 'scheduler', 'progressive.js')).href);
    for (const move of [false, true]) {
      let now = 0;
      const requests = [];
      const scheduler = new ProgressiveRasterScheduler({
        slots: () => [{ id: 0, role: 'shared', available: true }],
        has: task => task.kind === 'preview',
        render: (_, task) => {
          requests.push([task.pageIndex, now]);
          return new Promise(() => {});
        },
        prefetchRadius: 0,
      }, { now: () => now, wake: () => () => {} });
      const view = page => scheduler.update({
        pageCount: 2, activePage: page, visiblePages: [page],
        detailTiles: () => [{ kind: 'detail', key: 'tile/' + page, pageIndex: page }],
      });
      scheduler.reset();
      view(0);
      if (move) {
        now = 80;
        scheduler.invalidate();
        view(1);
      }
      now += 99;
      scheduler.pump();
      assert.deepEqual(requests, []);
      now++;
      scheduler.pump();
      assert.deepEqual(requests, move ? [[1, 180]] : [[0, 100]]);
    }
  });

  it('converts PDFium pixels to ImageData without swapping red and blue', async () => {
    // 0.1.9 rendered with FPDF_REVERSE_BYTE_ORDER (R,G,B,x) and then swapped bytes 0 and 2,
    // so red showed as blue. PDFit carried a local 0.1.9-pdfit.1 patch for that; 0.1.10
    // fixes it upstream by keeping the flag and only filling alpha.
    const entry = fileURLToPath(import.meta.resolve('@pdfgpu/core'));
    const engineDir = join(dirname(entry), 'engine');
    const core = readFileSync(join(engineDir, 'pdfiumCore.js'), 'utf8');
    assert.match(core, /const RENDER_FLAGS = FPDF_REVERSE_BYTE_ORDER;/);
    const { FPDF_REVERSE_BYTE_ORDER, pdfiumRgbxToRgba } = await import(pathToFileURL(join(engineDir, 'pixels.js')).href);
    assert.equal(FPDF_REVERSE_BYTE_ORDER, 0x10);
    // red, green, blue pixels as PDFium writes them with the flag (x = unspecified byte)
    const rgbx = new Uint8ClampedArray([255, 0, 0, 7, 0, 255, 0, 0, 0, 0, 255, 99]);
    assert.deepEqual([...pdfiumRgbxToRgba(rgbx)], [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
  });

  it('ships the PDFium worker next to the engine that loads it', () => {
    const entry = fileURLToPath(import.meta.resolve('@pdfgpu/core'));
    const engineDir = join(dirname(entry), 'engine');
    const engine = readFileSync(join(engineDir, 'pdfiumEngine.js'), 'utf8');
    assert.match(engine, /new Worker\(new URL\('\.\/pdfiumWorkerMain\.js', import\.meta\.url\)/);
    assert.ok(existsSync(join(engineDir, 'pdfiumWorkerMain.js')));
  });

  it('sizes the viewer canvas in device pixels up to the WebGPU texture limit', async () => {
    const entry = fileURLToPath(import.meta.resolve('@pdfgpu/core'));
    const { backingSize } = await import(pathToFileURL(join(dirname(entry), 'render', 'renderer.js')).href);
    assert.deepEqual(backingSize({ width: 1200, height: 900, pixelRatio: 1.5 }), { ratio: 1.5, width: 1800, height: 1350 });
    assert.deepEqual(backingSize({ width: 1200, height: 900 }), { ratio: 1, width: 1200, height: 900 });
    // Chrome presents a blank canvas without an error when a side exceeds 8192 pixels.
    const capped = backingSize({ width: 5000, height: 1000, pixelRatio: 2 });
    assert.equal(capped.width, 8192);
    assert.ok(capped.ratio < 2);
  });

  it('keeps interaction behavior framework-independent at the app boundary', () => {
    const state = createViewerInteractionState({ page: 3, pageCount: 6, mode: 'single' });
    const transition = reduceViewerInteraction(state, { type: 'key', key: 'PageDown' });
    assert.equal(transition.effects[0]?.type, 'navigate');
    assert.equal(transition.state.page, 4);
  });

  it('preserves PDFit-only viewer session state', () => {
    const model = new ViewerSessionModel();
    const values = [];
    const unsubscribe = model.subscribe(() => values.push(model.getColorAdjustments()));
    model.setColorAdjustments({ invert: true });
    model.setColorAdjustments({ brightness: 0.25, contrast: 1.5, saturation: 0 });
    const adjusted = { invert: true, brightness: 0.25, contrast: 1.5, saturation: 0 };
    model.setColorAdjustments(adjusted);
    assert.deepEqual(model.getColorAdjustments(), adjusted);
    model.setColorAdjustments(DEFAULT_COLOR_ADJUSTMENTS);
    assert.deepEqual(values, [{ ...DEFAULT_COLOR_ADJUSTMENTS, invert: true }, adjusted, DEFAULT_COLOR_ADJUSTMENTS]);
    unsubscribe();
  });

  it('interpolates PDFGPU preview progress so 35% fills the displayed gauge', () => {
    assert.equal(interpolatePdfGpuDisplayProgress(0), 0);
    assert.equal(interpolatePdfGpuDisplayProgress(12), 34);
    assert.equal(interpolatePdfGpuDisplayProgress(35), 100);
    assert.equal(interpolatePdfGpuDisplayProgress(70), 100);
  });
});
