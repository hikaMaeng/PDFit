import assert from 'node:assert/strict';
import test from 'node:test';
import { CanvasMoveModel } from '../dist/front/model/canvasPosition.js';
import { CanvasScroll } from '../dist/front/components/PdfGpuViewer/useCanvasMove.js';
import { bindCanvasTouch } from '../dist/front/components/PdfGpuViewer/canvasTouch.js';

function fixture(t) {
  class Element extends EventTarget { closest() { return null; } }
  Object.assign(globalThis, { Element, window: new EventTarget() });
  const frame = Object.assign(new Element(), {
    clientWidth: 800, clientHeight: 600, dataset: {},
    contains: target => target === frame,
    getBoundingClientRect: () => ({ left: 10, top: 30 }),
  });
  const model = new CanvasMoveModel();
  const scroll = new CanvasScroll();
  const viewport = { clientWidth: 800, clientHeight: 600, scrollLeft: 0, scrollTop: 2000, isConnected: true };
  const row = { viewport, left: 100, right: 700, top: 2000, bottom: 2600 };
  const state = { activePage: 4, zoom: 1, swipesCancelled: 0, zooms: 0 };
  const controller = {
    getState: () => state,
    getPageTransform(index) {
      assert.equal(index, 3);
      return { e: Math.max(0, 400 - 300 * state.zoom) - viewport.scrollLeft,
        f: 2000 * state.zoom - viewport.scrollTop };
    },
  };
  const dispose = bindCanvasTouch(frame, controller, {
    model, beginTouchPan: origin => scroll.pinch(row, origin),
  }, zoom => {
    state.zooms++;
    state.zoom = Math.min(5, Math.max(0.25, zoom));
    viewport.scrollTop = 2300 * state.zoom - 300;
  }, () => state.swipesCancelled++);
  t.after(() => { dispose(); delete globalThis.Element; delete globalThis.window; });
  const send = (type, touches, cancelable = true) => {
    const event = Object.assign(new Event('touch' + type, { cancelable }), { touches });
    frame.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const pair = (x, y, distance = 100) => [-1, 1].map(sign =>
    ({ clientX: 10 + x + sign * distance / 2, clientY: 30 + y, target: frame }));
  const position = () => [model.position.x, model.position.y];
  return { model, frame, state, viewport, pair, position, send, dispose };
}

test('one finger, controls, outside contacts and native scrolling stay unclaimed', t => {
  const { frame, send, pair, position, state } = fixture(t);
  const points = pair(100, 100);
  for (const type of ['start', 'move', 'end']) assert.equal(send(type, points.slice(0, 1)), false);
  assert.equal(state.swipesCancelled, 0);
  assert.equal(send('start', points, false), false);
  assert.equal(send('start', [points[0], { ...points[1], target: new Element() }]), false);
  frame.closest = () => frame;
  assert.equal(send('start', points), false);
  assert.equal(send('move', pair(300, 200, 200)), false);
  assert.deepEqual(position(), [0, 0]);
  assert.equal(state.zooms, 0);
});

test('parallel motion keeps fit mode, clamps the canvas and cancels the pending swipe', t => {
  const { model, send, pair, state, position } = fixture(t);
  model.position.moveTo(25, -5);
  assert.ok(send('start', pair(200, 200)));
  assert.ok(send('move', pair(230, 170, 105).reverse()));
  assert.deepEqual(position(), [55, -35]);
  assert.equal(state.swipesCancelled, 1);
  assert.equal(state.zooms, 0);
  assert.equal(model.isEnabled(), false);
  send('move', pair(1200, -700));
  assert.deepEqual(position(), [768, -568]);
  assert.ok(send('end', pair(100, 100).slice(1)));
  assert.ok(send('move', pair(400, 300).slice(1)));
  assert.ok(send('end', []));
  assert.deepEqual(position(), [768, -568]);
  assert.equal(send('move', []), false);
});

test('pinch and pan keep the same page point under the moving midpoint across zoom limits', t => {
  const { model, viewport, send, pair, state } = fixture(t);
  model.position.moveTo(10, 20);
  send('start', pair(360, 270));
  for (const [distance, scale] of [[200, 2], [300, 3], [600, 5], [10, 0.25], [100, 1]]) {
    send('move', pair(370, 290, distance));
    assert.equal(state.zoom, scale);
    const left = Math.max(0, 400 - 300 * scale);
    assert.equal(left + 250 * scale - viewport.scrollLeft + model.position.x, 370);
    assert.equal(2250 * scale - viewport.scrollTop + model.position.y, 290);
    if (scale >= 2) assert.deepEqual([model.position.x, model.position.y], [0, 0]);
  }
});

test('Move hands the first drag to two fingers and stays enabled after cancellation', t => {
  const { model, frame, send, pair, position, dispose } = fixture(t);
  model.setEnabled(true);
  model.start(9, 100, 100);
  frame.dataset.canvasDragging = '9';
  send('start', pair(100, 100));
  assert.equal(frame.dataset.canvasDragging, undefined);
  send('move', pair(150, 160));
  model.dragTo(9, 300, 300, 768, 568);
  assert.deepEqual(position(), [50, 60]);
  assert.ok(send('cancel', []));
  assert.equal(model.isEnabled(), true);
  send('start', pair(100, 100));
  send('start', [...pair(100, 100), pair(120, 200)[0]]);
  send('end', pair(100, 100));
  send('move', pair(300, 300));
  assert.deepEqual(position(), [50, 60]);
  window.dispatchEvent(new Event('blur'));
  assert.equal(send('move', pair(300, 300)), false);
  dispose();
  assert.equal(send('start', pair(100, 100)), false);
});
