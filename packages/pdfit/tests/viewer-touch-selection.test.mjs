import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { bindTouchSelection } from '../dist/front/viewer/text-selection/touchSelection.js';
import { usePdfPan } from '../dist/front/components/PdfGpuViewer/usePdfPan.js';

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  class Element extends EventTarget {
    dataset = {};
    closest(selector) {
      if (selector === '[data-pdf-text-run]' && this === run) return run;
      if (selector === '[data-pdf-document-text]') return root;
      return null;
    }
  }
  class Text {}
  const root = new Element(), run = new Element(), viewport = new Element();
  const node = Object.assign(new Text(), { textContent: 'first second', parentElement: run, isConnected: true });
  run.firstChild = node;
  root.contains = child => child === node;
  const selection = {
    isCollapsed: true,
    setBaseAndExtent(anchor, start, focus, end) {
      Object.assign(this, { anchorNode: anchor, focusNode: focus, start, end, isCollapsed: false });
    },
    extend(focus, end) { this.end = end; },
  };
  const document = Object.assign(new EventTarget(), {
    caretRangeFromPoint: x => ({ startContainer: node, startOffset: x }),
    elementFromPoint: () => null,
  });
  const window = Object.assign(new EventTarget(), { setTimeout, clearTimeout, getSelection: () => selection });
  Object.assign(globalThis, { Element, Text, document, window });
  let copies = 0;
  const dispose = bindTouchSelection(root, viewport, () => copies++);
  t.after(() => {
    dispose();
    for (const key of ['Element', 'Text', 'document', 'window']) delete globalThis[key];
  });
  const pointer = (type, opts = {}) => {
    const event = Object.assign(new Event(type), {
      pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 8, clientY: 20, ...opts,
    });
    Object.defineProperty(event, 'target', { value: opts.hit ?? run });
    document.dispatchEvent(event);
  };
  const drag = () => root.dispatchEvent(Object.assign(new Event('touchmove', { cancelable: true }), { touches: [{}] }));
  return { pointer, root, run, selection, viewport, drag, dispose, copies: () => copies };
}

test('only a stationary hold selects and takes over the drag until release', t => {
  const f = fixture(t);
  f.pointer('pointerdown');
  assert.equal(f.root.dataset.touchPending, '');
  t.mock.timers.tick(649);
  assert.equal(f.selection.isCollapsed, true);
  assert.equal(f.drag(), true);
  t.mock.timers.tick(1);
  assert.deepEqual([f.selection.start, f.selection.end, f.copies()], [6, 12, 1]);
  assert.equal(f.root.dataset.touchPending, undefined);
  assert.equal(f.drag(), false);
  f.pointer('pointermove', { clientX: 1 });
  assert.equal(f.selection.end, 1);
  f.pointer('pointerup');
  assert.equal(f.drag(), true);
});

for (const [name, abort] of Object.entries({
  swipe: f => f.pointer('pointermove', { clientY: 100 }),
  diagonal: f => f.pointer('pointermove', { clientX: 16, clientY: 28 }),
  tap: f => f.pointer('pointerup'),
  cancel: f => f.pointer('pointercancel'),
  scroll: f => f.viewport.dispatchEvent(new Event('scroll')),
  pinch: f => f.pointer('pointerdown', { pointerId: 2, isPrimary: false, hit: f.viewport }),
  unmount: f => f.dispose(),
  recycled: f => { f.root.contains = () => false; },
})) {
  test(name + ' leaves scrolling free and cancels selection', t => {
    const f = fixture(t);
    f.pointer('pointerdown');
    abort(f);
    t.mock.timers.tick(1000);
    assert.equal(f.copies(), 0);
    assert.equal(f.selection.isCollapsed, true);
    assert.equal(f.root.dataset.touchPending, undefined);
    assert.equal(f.drag(), true);
  });
}

test('native touch never starts manual pan, mouse still selects text and pans margins', t => {
  const f = fixture(t);
  let pan;
  const viewport = Object.assign(f.viewport, { scrollTop: 100, scrollLeft: 0 });
  function Probe() {
    pan = usePdfPan({ current: viewport }, true, () => {}, 'native');
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  let captures = 0, prevented = 0;
  const input = { button: 0, buttons: 1, isPrimary: true, pointerId: 1, clientX: 8, clientY: 100,
    currentTarget: { setPointerCapture() { captures++; } }, preventDefault() { prevented++; } };
  for (const [pointerType, target] of [['touch', f.run], ['touch', viewport]]) {
    pan.pointerDown({ ...input, pointerType, target });
    pan.pointerMove({ ...input, pointerType, target, clientY: 20 });
    assert.deepEqual([captures, prevented, viewport.scrollTop], [0, 0, 100]);
  }
  const mouse = { ...input, pointerType: 'mouse', target: f.run };
  pan.pointerDown(mouse);
  pan.mouseDown({ ...mouse, detail: 2 });
  pan.pointerMove({ ...mouse, clientX: 3 });
  assert.deepEqual([captures, prevented], [0, 0]);
  pan.pointerDown(mouse);
  pan.mouseDown({ ...mouse, detail: 1 });
  pan.pointerMove({ ...mouse, clientX: 3 });
  assert.deepEqual([captures, prevented, f.selection.start, f.selection.end], [1, 1, 8, 3]);
  pan.pointerUp({ ...mouse, currentTarget: { hasPointerCapture: () => false } });
  f.pointer('pointerdown', { pointerType: 'mouse' });
  t.mock.timers.tick(1000);
  assert.equal(f.copies(), 0);
  pan.pointerDown({ ...input, pointerType: 'mouse', target: viewport });
  pan.pointerMove({ ...input, pointerType: 'mouse', target: viewport, clientY: 20 });
  assert.deepEqual([captures, prevented, viewport.scrollTop], [2, 3, 180]);
});
