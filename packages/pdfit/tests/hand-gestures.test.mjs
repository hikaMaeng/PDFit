import assert from 'node:assert/strict';
import test from 'node:test';
import { GestureLatch, recognizePose } from '../dist/front/viewer/hand-gestures/recognizePose.js';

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

test('only index and index-plus-middle classify as page commands', () => {
  assert.equal(recognizePose(hand([0])), 'next');
  assert.equal(recognizePose(hand([0, 1])), 'previous');
  assert.equal(recognizePose(hand([])), 'neutral');
  assert.equal(recognizePose(hand([1])), 'neutral');
  assert.equal(recognizePose(hand([0, 1, 2])), 'neutral');
  assert.equal(recognizePose(hand([0], true)), 'neutral');
  assert.equal(recognizePose(hand([0, 1]).map(({ x, y, z }) => ({ x: y * 2, y: -x * 2, z: z * 2 }))), 'previous');
  assert.equal(recognizePose(undefined), 'uncertain');
});

test('a held gesture stays latched through uncertainty and releases on a stable different pose', () => {
  const latch = new GestureLatch();
  assert.equal(latch.accept('next', 0), undefined);
  assert.equal(latch.accept('next', 66), 'next');
  assert.equal(latch.accept('next', 132), undefined);
  assert.equal(latch.accept('uncertain', 200), undefined);
  assert.equal(latch.accept('uncertain', 266), undefined);
  assert.equal(latch.accept('next', 330), undefined);
  assert.equal(latch.accept('next', 396), undefined);
  assert.equal(latch.accept('neutral', 462), undefined);
  assert.equal(latch.accept('next', 528), undefined);
  assert.equal(latch.accept('next', 594), undefined);
  assert.equal(latch.accept('neutral', 660), undefined);
  assert.equal(latch.accept('neutral', 726), undefined);
  assert.equal(latch.accept('next', 792), undefined);
  assert.equal(latch.accept('next', 858), 'next');
  assert.equal(latch.accept('previous', 924), undefined);
  assert.equal(latch.accept('previous', 990), 'previous');
  assert.equal(latch.accept('previous', 1056), undefined);
});

test('one frame before a stalled camera cannot establish a stable pose', () => {
  const latch = new GestureLatch();
  assert.equal(latch.accept('next', 0), undefined);
  assert.equal(latch.accept('next', 850), undefined);
  assert.equal(latch.accept('next', 916), 'next');
});
