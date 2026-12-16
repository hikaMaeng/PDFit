import assert from 'node:assert/strict';
import test from 'node:test';
import { adjustPopupRect, fitPopupRect, getPopupPreference } from '../dist/front/model/viewerPopupGeometry.js';

const bounds = { width: 800, height: 640 };
const minimum = { width: 210, height: 96 };
const empty = { x: 80, y: 12, width: 220, height: 96 };

test('resizing the clip list keeps its title in place and the handle inside the viewer', () => {
  const large = adjustPopupRect(empty, 'resize', 900, 700, bounds, minimum);
  assert.deepEqual(large, { x: 80, y: 12, width: 712, height: 620 });
  assert.deepEqual(adjustPopupRect(large, 'resize', -900, -700, bounds, minimum),
    { x: 80, y: 12, ...minimum });
  assert.deepEqual(fitPopupRect(large, { width: 160, height: 100 }, minimum),
    { x: 8, y: 8, width: 144, height: 84 });
});

test('reopening clips restores the resized panel independently of the outline and other books', () => {
  const sized = adjustPopupRect(empty, 'resize', 80, 120, bounds, minimum);
  getPopupPreference('clips', 'first.pdf').save(sized);
  assert.deepEqual(getPopupPreference('clips', 'first.pdf').getSnapshot(), { ...empty, width: 300, height: 216 });
  assert.equal(getPopupPreference('outline', 'first.pdf').getSnapshot(), null);
  assert.equal(getPopupPreference('clips', 'second.pdf').getSnapshot(), null);
});
