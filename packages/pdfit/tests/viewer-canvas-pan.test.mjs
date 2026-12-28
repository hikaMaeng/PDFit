import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanvasMoveModel } from '../dist/front/model/canvasPosition.js';
import { CanvasScroll } from '../dist/front/components/PdfGpuViewer/useCanvasMove.js';

function setup() {
  const model = new CanvasMoveModel();
  const scroll = new CanvasScroll();
  const viewport = { clientWidth: 800, clientHeight: 600, scrollLeft: 150, scrollTop: 5200, isConnected: true };
  const row = { viewport, left: 0, right: 1200, top: 5000, bottom: 6000 };
  const start = () => assert.ok(model.start(1, 0, 0, !model.isEnabled(), scroll.begin(row)));
  const drag = (x, y) => {
    model.dragTo(1, x, y, 768, 568);
    return [viewport.scrollLeft, viewport.scrollTop, model.position.x, model.position.y];
  };
  return { model, scroll, viewport, row, start, drag };
}

test('Shift drag reveals hidden content on both axes before exposing background', () => {
  const { start, drag, model } = setup();
  start();
  assert.deepEqual(drag(75, 146), [75, 5054, 0, 0]);
  assert.deepEqual(drag(175, 260), [0, 5000, 25, 60]);
  assert.deepEqual(drag(140, 220), [10, 5000, 0, 20]);
  assert.deepEqual(drag(-300, -250), [400, 5400, -50, -50]);
  assert.deepEqual(drag(0, 0), [150, 5200, 0, 0]);
  assert.equal(model.isEnabled(), false);
});

test('Move keeps the same row, consumes the previous margin and resets both axes', () => {
  const { start, drag, model, scroll, viewport } = setup();
  model.setEnabled(true);
  start();
  assert.deepEqual(drag(200, 300), [0, 5000, 50, 100]);
  model.finish(1);
  start();
  assert.deepEqual(drag(-20, -10), [0, 5000, 30, 90]);
  assert.deepEqual(drag(-80, -140), [30, 5040, 0, 0]);
  scroll.reset();
  assert.deepEqual([viewport.scrollLeft, viewport.scrollTop], [150, 5200]);
});

test('a fitting page stays free to move without scrolling into adjacent rows', () => {
  const { start, drag, row } = setup();
  Object.assign(row, { left: 200, right: 850, top: 5250, bottom: 5750 });
  start();
  assert.deepEqual(drag(-300, 120), [150, 5200, -300, 120]);
  assert.deepEqual(drag(900, -800), [150, 5200, 768, -568]);
});

test('continuous mode scrolls past the current row and reset respects later navigation', () => {
  const { start, drag, row, viewport, scroll } = setup();
  Object.assign(row, { top: 0, bottom: 20000 });
  start();
  assert.deepEqual(drag(-100, -400), [250, 5600, 0, 0]);
  viewport.scrollTop = 8000;
  scroll.reset();
  assert.deepEqual([viewport.scrollLeft, viewport.scrollTop], [150, 8000]);
});

test('zoom after moving reveals hidden text and reset uses the new scale', () => {
  const { model, row, viewport, scroll } = setup();
  scroll.move(viewport, 50, 5100);
  model.position.moveTo(70, 120);
  scroll.forget();
  Object.assign(viewport, { scrollLeft: 0, scrollTop: 8125 });
  Object.assign(row, { left: 90, right: 710, top: 8000, bottom: 8850 });
  scroll.reflow(row, model.position);
  assert.deepEqual([viewport.scrollLeft, viewport.scrollTop, model.position.x, model.position.y], [0, 8005, 70, 0]);
  assert.ok(scroll.matches(viewport));
  scroll.reset();
  assert.deepEqual([viewport.scrollLeft, viewport.scrollTop], [0, 8125]);
});
