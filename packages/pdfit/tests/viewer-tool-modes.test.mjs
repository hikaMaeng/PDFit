import assert from 'node:assert/strict';
import test from 'node:test';
import { ViewerToolModel, canEditAnnotation } from '../dist/front/viewer/toolModel.js';
import { annotationFromGesture, resizeAnnotation } from '../dist/front/annotation/model.js';

const types = { highlight: 'highlight', text: 'text', pen: 'ink', rectangle: 'rectangle',
  circle: 'circle', line: 'line', arrow: 'arrow', sticker: 'sticker' };

test('closing the sticker popup ends editing and never deactivates another tool', () => {
  const model = new ViewerToolModel();
  model.toggleTool('sticker');
  assert.equal(canEditAnnotation(model.getTool(), 'sticker'), true);
  model.closeStickerPicker();
  assert.equal(canEditAnnotation(model.getTool(), 'sticker'), false);
  model.toggleTool('text');
  model.closeStickerPicker();
  assert.equal(model.getTool(), 'text');
});

test('an annotation responds only to its own tool, including pen strokes', () => {
  for (const tool of ['select', 'bookmark', ...Object.keys(types)]) {
    for (const type of Object.values(types)) {
      assert.equal(canEditAnnotation(tool, type), types[tool] === type, tool + ' / ' + type);
    }
  }
});

test('the clip list and edit mode change together and the active tool toggles off', () => {
  const model = new ViewerToolModel();
  const events = [];
  const stop = model.subscribe(() => events.push([model.getTool(), model.isClipPanelOpen()]));
  assert.equal(model.getTool(), 'select');
  assert.equal(model.isClipPanelOpen(), false);
  model.toggleTool('bookmark');
  model.activate('bookmark');
  model.toggleTool('bookmark');
  model.activate('bookmark');
  model.closeClipPanel();
  model.closeClipPanel();
  assert.deepEqual(events, [['bookmark', true], ['select', false], ['bookmark', true], ['select', false]]);
  stop();
  for (const tool of Object.keys(types)) {
    model.toggleTool('bookmark');
    model.toggleTool(tool);
    model.closeClipPanel();
    assert.equal(model.isClipPanelOpen(), false);
    assert.equal(model.getTool(), tool);
    model.toggleTool(tool);
    assert.equal(model.getTool(), 'select');
  }
});

test('horizontal and vertical lines retain the opposite endpoint and arrow direction', () => {
  const start = { x: 100, y: 50 };
  const moved = { x: 30, y: 15 };
  for (const tool of ['line', 'arrow']) {
    for (const end of [{ x: 10, y: 50 }, { x: 100, y: 5 }]) {
      const item = annotationFromGesture({ tool, id: 'one', documentId: 'doc', pageIndex: 0, start, end, points: [] });
      assert.deepEqual(resizeAnnotation(item, 'start', moved).geometry, { start: moved, end });
      assert.deepEqual(resizeAnnotation(item, 'end', moved).geometry, { start, end: moved });
      assert.deepEqual(item.geometry, { start, end });
    }
  }
});
