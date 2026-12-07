import assert from 'node:assert/strict';
import test from 'node:test';
import { GestureLatch, recognizePose } from '../dist/front/viewer/hand-gestures/recognizePose.js';
import { parseGestureBindings } from '../dist/front/model/media-inputs/gestureBindings.js';

function hand(extended, thumbOut = false) {
  const points = [{ x: 0, y: 0, z: 0 }];
  const finger = (...joints) => joints.forEach(([x, y, z = 0]) => points.push({ x, y, z }));
  finger([-0.2, 0.3], [-0.43, 0.54], [-0.72, 0.62], thumbOut ? [-1.1, 0.7] : [-0.23, 0.85]);
  [-0.3, 0, 0.3, 0.6].forEach((x, index) => {
    const open = extended.includes(index);
    finger([x, 1], [x, 1.4], open ? [x, 1.65] : [x, 1.34, 0.25], open ? [x, 1.87] : [x, 1.1, 0.35]);
  });
  return points;
}

test('pointing and victory preserve the existing landmark rules', () => {
  assert.equal(recognizePose(hand([0])), 'Pointing_Up');
  assert.equal(recognizePose(hand([0, 1])), 'Victory');
  assert.equal(recognizePose(hand([])), 'neutral');
  assert.equal(recognizePose(hand([1])), 'neutral');
  assert.equal(recognizePose(hand([0, 1, 2])), 'neutral');
  assert.equal(recognizePose(hand([0], true)), 'neutral');
  assert.equal(recognizePose(hand([0, 1]).map(({ x, y, z }) => ({ x: y * 2, y: -x * 2, z: z * 2 }))), 'Victory');
  assert.equal(recognizePose(undefined), 'uncertain');
});

test('a held gesture stays latched through uncertainty and releases on a stable different pose', () => {
  const latch = new GestureLatch();
  assert.equal(latch.accept('Pointing_Up', 0), undefined);
  assert.equal(latch.accept('Pointing_Up', 66), 'Pointing_Up');
  assert.equal(latch.accept('Pointing_Up', 132), undefined);
  assert.equal(latch.accept('uncertain', 200), undefined);
  assert.equal(latch.accept('uncertain', 266), undefined);
  assert.equal(latch.accept('Pointing_Up', 330), undefined);
  assert.equal(latch.accept('Pointing_Up', 396), undefined);
  assert.equal(latch.accept('neutral', 462), undefined);
  assert.equal(latch.accept('Pointing_Up', 528), undefined);
  assert.equal(latch.accept('Pointing_Up', 594), undefined);
  assert.equal(latch.accept('neutral', 660), undefined);
  assert.equal(latch.accept('neutral', 726), undefined);
  assert.equal(latch.accept('Pointing_Up', 792), undefined);
  assert.equal(latch.accept('Pointing_Up', 858), 'Pointing_Up');
  assert.equal(latch.accept('Victory', 924), undefined);
  assert.equal(latch.accept('Victory', 990), 'Victory');
  assert.equal(latch.accept('Victory', 1056), undefined);
});

test('one frame before a stalled camera cannot establish a stable pose', () => {
  const latch = new GestureLatch();
  assert.equal(latch.accept('Pointing_Up', 0), undefined);
  assert.equal(latch.accept('Pointing_Up', 850), undefined);
  assert.equal(latch.accept('Pointing_Up', 916), 'Pointing_Up');
});

test('only sufficiently confident built-in gestures trigger commands when a hand is visible', () => {
  for (const categoryName of ['Closed_Fist', 'Open_Palm', 'Thumb_Up', 'Thumb_Down', 'ILoveYou']) {
    assert.equal(recognizePose(hand([]), { categoryName, score: 0.9 }), categoryName);
    assert.equal(recognizePose(hand([]), { categoryName, score: 0.2 }), 'neutral');
    assert.equal(recognizePose(undefined, { categoryName, score: 0.9 }), 'uncertain');
  }
});

test('existing browsers retain defaults and stored commands are validated independently', () => {
  for (const raw of [null, '{', 'null', '"invalid"']) {
    const defaults = parseGestureBindings(raw);
    assert.equal(defaults.Pointing_Up, 'nextPage');
    assert.equal(defaults.Victory, 'previousPage');
    assert.equal(defaults.Thumb_Up, 'none');
  }
  const saved = parseGestureBindings('{"Pointing_Up":"none","Thumb_Up":"zoomIn","Victory":"deletePage","__proto__":{}}');
  assert.equal(saved.Pointing_Up, 'none');
  assert.equal(saved.Thumb_Up, 'zoomIn');
  assert.equal(saved.Victory, 'previousPage');
  assert.equal(Object.hasOwn(saved, '__proto__'), false);
});
