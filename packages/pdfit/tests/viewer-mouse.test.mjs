import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanvasMoveModel } from '../dist/front/model/canvasPosition.js';
import { canvasDragHandlers } from '../dist/front/components/PdfGpuViewer/CanvasMoveSurface.js';
import { zoomOnCtrlWheel } from '../dist/front/components/viewerWheel.js';

test('Ctrl+wheel consumes each event once and leaves plain wheel alone', () => {
  const steps = [];
  for (const [ctrlKey, deltaY] of [[true, -120], [true, 6], [true, 0], [false, -100]]) {
    const event = new Event('wheel', { cancelable: true });
    Object.assign(event, { ctrlKey, deltaY });
    assert.equal(zoomOnCtrlWheel(event, step => steps.push(step)), ctrlKey);
    assert.equal(event.defaultPrevented, ctrlKey);
    assert.equal(event.cancelBubble, ctrlKey);
  }
  assert.deepEqual(steps, [1, -1]);
});

function dragFixture(t) {
  class Target { closest() { return null; } }
  const original = globalThis.Element;
  globalThis.Element = Target;
  t.after(() => { if (original) globalThis.Element = original; else delete globalThis.Element; });
  const model = new CanvasMoveModel();
  const target = new Target();
  const frame = {
    clientWidth: 300, clientHeight: 200, dataset: {},
    contains: node => node === target,
    setPointerCapture(id) { this.pointer = id; },
    hasPointerCapture(id) { return this.pointer === id; },
  };
  const down = {
    currentTarget: frame, target, pointerId: 1, isPrimary: true, pointerType: 'mouse',
    button: 0, clientX: 20, clientY: 40, shiftKey: true,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
  };
  return { model, frame, down, handlers: canvasDragHandlers(model, false) };
}

test('Shift drag moves the canvas without toggling the tool, even if Shift is released first', t => {
  const { model, frame, down, handlers } = dragFixture(t);
  model.position.moveTo(7, -5);
  model.subscribe(() => assert.fail('toolbar state changed'));
  handlers.onPointerDownCapture(down);
  assert.ok(down.prevented && down.stopped);
  assert.equal(model.isEnabled(), false);
  handlers.onPointerMoveCapture({ ...down, shiftKey: false, clientX: 60, clientY: 15 });
  assert.deepEqual([model.position.x, model.position.y], [47, -30]);
  handlers.onPointerUpCapture(down);
  assert.equal(frame.dataset.canvasDragging, undefined);
  handlers.onPointerMoveCapture(down);
  assert.deepEqual([model.position.x, model.position.y], [47, -30]);
  assert.equal(model.start(2, 0, 0), false);
});

test('cancel and capture loss end only the matching drag, preserving explicit Move mode', t => {
  const { model, down, handlers } = dragFixture(t);
  for (const finish of [handlers.onPointerCancelCapture, handlers.onLostPointerCapture]) {
    handlers.onPointerDownCapture(down);
    finish({ ...down, pointerId: 2 });
    assert.equal(model.start(2, 0, 0, true), false);
    finish(down);
    assert.equal(model.start(2, 0, 0, true), true);
    model.finish(2);
  }
  model.setEnabled(true);
  handlers.onPointerDownCapture({ ...down, shiftKey: false });
  handlers.onPointerMoveCapture({ ...down, clientX: 900, clientY: -900 });
  handlers.onPointerUpCapture(down);
  assert.deepEqual([model.position.x, model.position.y], [268, -168]);
  assert.equal(model.isEnabled(), true);
});

test('ordinary selection, secondary pointers and controls keep their input', t => {
  const { model, frame, down, handlers } = dragFixture(t);
  for (const changes of [{ shiftKey: false }, { button: 2 }, { isPrimary: false }, { pointerType: 'touch' }]) {
    handlers.onPointerDownCapture({ ...down, ...changes });
  }
  canvasDragHandlers(model, true).onPointerDownCapture(down);
  down.target.closest = () => down.target;
  handlers.onPointerDownCapture(down);
  assert.equal(frame.pointer, undefined);
});
