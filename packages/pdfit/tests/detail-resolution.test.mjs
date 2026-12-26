import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BASE_DETAIL_DPI,
  detailDpiForView,
  syncDetailDpi
} from '../dist/front/components/PdfGpuViewer/detailResolution.js';

describe('viewer detail resolution', () => {
  it('keeps 192 DPI at 100% on 1x and 2x displays', () => {
    assert.equal(BASE_DETAIL_DPI, 192);
    assert.equal(detailDpiForView(1, 1), 192);
    assert.equal(detailDpiForView(1, 2), 192);
  });

  it('matches zoom and display density in 48 DPI steps up to 384', () => {
    assert.equal(detailDpiForView(1.25, 2), 240);
    assert.equal(detailDpiForView(1.5, 2), 288);
    assert.equal(detailDpiForView(2, 2), 384);
    assert.equal(detailDpiForView(5, 2), 384);
  });

  it('never drops below the base or lower than the zoom needs', () => {
    assert.equal(detailDpiForView(0.5, 1), 192);
    assert.equal(detailDpiForView(2, 1), 192);
    assert.equal(detailDpiForView(3, 1), 288);
  });

  it('falls back to 1x for invalid zoom or pixel ratio', () => {
    assert.equal(detailDpiForView(0, 2), 192);
    assert.equal(detailDpiForView(Number.NaN, 2), 192);
    assert.equal(detailDpiForView(1.5, 0), 192);
    assert.equal(detailDpiForView(1.5, Number.NaN), 192);
  });

  it('updates the controller only when the target DPI changes', () => {
    const calls = [];
    const controller = {
      state: { zoom: 1.5, detailDpi: 192 },
      getState() { return this.state; },
      setDetailDpi(dpi) {
        calls.push(dpi);
        this.state = { ...this.state, detailDpi: dpi };
      },
    };
    assert.equal(syncDetailDpi(controller, 2), true);
    assert.deepEqual(calls, [288]);
    assert.equal(syncDetailDpi(controller, 2), false);
    assert.deepEqual(calls, [288]);
    controller.state = { zoom: 1, detailDpi: 288 };
    assert.equal(syncDetailDpi(controller, 2), true);
    assert.deepEqual(calls, [288, 192]);
  });
});
