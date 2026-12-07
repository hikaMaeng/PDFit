import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { recognizeFingers, recognizeHandSurface, recognizePose } from '../dist/front/viewer/hand-gestures/recognizePose.js';
import { parseGestureBindings, parseGestureRules } from '../dist/front/model/media-inputs/gestureBindings.js';
import { GestureRuleMatcher, recognitionPlan } from '../dist/front/viewer/hand-gestures/matchGestureRules.js';
import { FaceSignalsTracker } from '../dist/front/viewer/hand-gestures/recognizeFace.js';


const recordedFingers = JSON.parse(readFileSync(new URL('./fixtures/gesture-finger-landmarks.json', import.meta.url), 'utf8'));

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
  const matcher = new GestureRuleMatcher(parseGestureRules(null, null));
  const accept = (pose, now) => matcher.accept({ hands: pose ? [{ pose }] : [] }, now).commands[0];
  assert.equal(accept('Pointing_Up', 0), undefined);
  assert.equal(accept('Pointing_Up', 66), 'nextPage');
  assert.equal(accept('Pointing_Up', 132), undefined);
  assert.equal(accept('uncertain', 200), undefined);
  assert.equal(accept(undefined, 266), undefined);
  assert.equal(accept('Pointing_Up', 330), undefined);
  assert.equal(accept('Pointing_Up', 396), undefined);
  assert.equal(accept('neutral', 462), undefined);
  assert.equal(accept('Pointing_Up', 528), undefined);
  assert.equal(accept('Pointing_Up', 594), undefined);
  assert.equal(accept('neutral', 660), undefined);
  assert.equal(accept('neutral', 726), undefined);
  assert.equal(accept('Pointing_Up', 792), undefined);
  assert.equal(accept('Pointing_Up', 858), 'nextPage');
  assert.equal(accept('Victory', 924), undefined);
  assert.equal(accept('Victory', 990), 'previousPage');
  assert.equal(accept('Victory', 1056), undefined);
});

test('one frame before a stalled camera cannot establish a stable pose', () => {
  const matcher = new GestureRuleMatcher(parseGestureRules(null, null));
  const accept = (pose, now) => matcher.accept({ hands: pose ? [{ pose }] : [] }, now).commands[0];
  assert.equal(accept('Pointing_Up', 0), undefined);
  assert.equal(accept('Pointing_Up', 850), undefined);
  assert.equal(accept('Pointing_Up', 916), 'nextPage');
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

test('migration preserves custom commands and distinguishes an empty rule list from missing settings', () => {
  const legacy = '{"Pointing_Up":"none","Victory":"none","Thumb_Up":"zoomIn"}';
  assert.deepEqual(parseGestureRules(null, legacy), [{
    id: 'Thumb_Up', name: '', command: 'zoomIn', trigger: 'once', intervalMs: 500, mix: false, conditions: [{ target: 'handPose', action: 'Thumb_Up' }],
  }]);
  assert.deepEqual(parseGestureRules('[]', legacy), []);
  assert.deepEqual(parseGestureRules(JSON.stringify([
    { id: 'broken', command: 'nextPage', conditions: [{ target: 'head', action: 'blink' }] },
    { id: 'no-finger', command: 'nextPage', conditions: [{ target: 'leftFingers', action: 'extend' }] },
    { id: 'valid', command: 'zoomOut', conditions: [{ target: 'rightEye', action: 'blink' }] },
  ]), legacy).map(({ id }) => id), ['valid']);
});

test('repeat and mix options round-trip and invalid intervals use the default', () => {
  const conditions = [{ target: 'handPose', action: 'Pointing_Up' }];
  const rule = { id: 'repeat', name: 'Reader', conditions, command: 'nextPage', trigger: 'repeat', intervalMs: 500, mix: true };
  assert.deepEqual(parseGestureRules(JSON.stringify([rule]), null), [rule]);
  for (const intervalMs of [0, -250, 1.5, '1000', null]) {
    assert.equal(parseGestureRules(JSON.stringify([{ ...rule, intervalMs }]), null)[0].intervalMs, undefined);
  }
});

test('a held gesture repeats at its configured interval with no catch-up burst', () => {
  const rule = { id: 'reader', conditions: [{ target: 'handPose', action: 'Pointing_Up' }],
    command: 'nextPage', trigger: 'repeat', intervalMs: 500, mix: false };
  const matcher = new GestureRuleMatcher([rule]);
  const held = { hands: [{ pose: 'Pointing_Up' }] };
  const missing = { hands: [] };
  const accept = (time, frame = held) => matcher.accept(frame, time);
  assert.deepEqual(accept(0).commands, []);
  assert.deepEqual(accept(60).commands, ['nextPage']);
  assert.deepEqual(accept(300).commands, []);
  assert.deepEqual(accept(559).commands, []);
  assert.deepEqual(accept(560).commands, ['nextPage']);
  assert.deepEqual(accept(800, missing), { recognized: [], commands: [] });
  assert.deepEqual(accept(2000).commands, []);
  assert.deepEqual(accept(2060).commands, ['nextPage']);
  assert.deepEqual(accept(2070).commands, []);
  assert.deepEqual(accept(2080, { hands: [{ pose: 'neutral' }] }).commands, []);
  assert.deepEqual(accept(2140, { hands: [{ pose: 'neutral' }] }).commands, []);
  assert.deepEqual(accept(2200).commands, []);
  assert.deepEqual(accept(2260).commands, ['nextPage']);
});

test('the repeat timer runs between inference frames and stops when recognition is lost', () => {
  const matcher = new GestureRuleMatcher([{
    id: 'repeat', conditions: [{ target: 'handPose', action: 'Pointing_Up' }],
    command: 'nextPage', trigger: 'repeat', intervalMs: 500, mix: false,
  }]);
  const held = { hands: [{ pose: 'Pointing_Up' }] };
  matcher.accept(held, 0);
  assert.deepEqual(matcher.accept(held, 80).commands, ['nextPage']);
  assert.equal(matcher.nextRepeatAt(), 580);
  assert.deepEqual(matcher.repeat(579), []);
  assert.deepEqual(matcher.repeat(580), ['nextPage']);
  assert.equal(matcher.nextRepeatAt(), Infinity);
  matcher.accept(held, 630);
  assert.equal(matcher.nextRepeatAt(), 1080);
  assert.deepEqual(matcher.accept({ hands: [] }, 900), { recognized: [], commands: [] });
  assert.deepEqual(matcher.repeat(1080), []);
  matcher.accept(held, 1100);
  assert.deepEqual(matcher.accept(held, 1160).commands, ['nextPage']);
  assert.deepEqual(matcher.repeat(1900), []);
  assert.equal(matcher.nextRepeatAt(), Infinity);
});

test('mix lets a less specific gesture coexist while tests report and clear command-free gestures', () => {
  const index = { target: 'leftFingers', finger: 'index', action: 'extend' };
  const middle = { target: 'leftFingers', finger: 'middle', action: 'extend' };
  const broad = { id: 'index', conditions: [index], command: 'nextPage', trigger: 'once', mix: false };
  const narrow = { id: 'two', conditions: [index, middle], command: 'zoomIn', trigger: 'once', mix: false };
  const frame = { hands: [{ side: 'left', fingers: recognizeFingers(hand([0, 1])) }] };
  const exclusive = new GestureRuleMatcher([broad, narrow]);
  exclusive.accept(frame, 0);
  assert.deepEqual(exclusive.accept(frame, 60), { recognized: ['two'], commands: ['zoomIn'] });
  const indexOnly = { hands: [{ side: 'left', fingers: recognizeFingers(hand([0])) }] };
  assert.deepEqual(exclusive.accept(indexOnly, 120).commands, []);
  assert.deepEqual(exclusive.accept(indexOnly, 180), { recognized: ['index'], commands: ['nextPage'] });
  exclusive.accept(frame, 240);
  assert.deepEqual(exclusive.accept(frame, 300).commands, ['zoomIn']);
  exclusive.accept(indexOnly, 360);
  assert.deepEqual(exclusive.accept(indexOnly, 420), { recognized: ['index'], commands: [] });
  const mixed = new GestureRuleMatcher([{ ...broad, mix: true }, narrow]);
  mixed.accept(frame, 0);
  assert.deepEqual(mixed.accept(frame, 60), { recognized: ['two', 'index'], commands: ['zoomIn', 'nextPage'] });
  const preview = new GestureRuleMatcher([{ ...broad, mix: true, command: 'none' }, { ...narrow, command: 'none' }]);
  preview.accept(frame, 0);
  assert.deepEqual(preview.accept(frame, 60), { recognized: ['two', 'index'], commands: [] });
  assert.deepEqual(preview.accept({ hands: [] }, 100), { recognized: [], commands: [] });
  assert.deepEqual(recognitionPlan([{ ...broad, command: 'none' }]), { hands: 2, face: false });
});

test('combined gestures require every condition and take precedence over an overlapping gesture', () => {
  const index = { target: 'leftFingers', finger: 'index', action: 'extend' };
  const palm = { target: 'rightHand', action: 'showPalm' };
  const mouth = { target: 'mouth', action: 'smile' };
  const rules = [
    { id: 'simple', conditions: [index], command: 'nextPage' },
    { id: 'combined', conditions: [index, palm, mouth], command: 'zoomIn' },
  ];
  const matcher = new GestureRuleMatcher(rules);
  const frame = (smile, surface = 'showPalm') => ({
    hands: [{ side: 'left', fingers: recognizeFingers(hand([0])) }, { side: 'right', surface }],
    face: { mouth: { smile } },
  });
  assert.deepEqual(recognitionPlan(rules), { hands: 2, face: true });
  assert.equal(matcher.accept(frame(true), 0).commands[0], undefined);
  assert.equal(matcher.accept(frame(true), 66).commands[0], 'zoomIn');
  assert.equal(matcher.accept(frame(false), 132).commands[0], undefined);
  assert.equal(matcher.accept(frame(false), 198).commands[0], 'nextPage');
  assert.equal(matcher.accept(frame(true, 'showBack'), 264).commands[0], undefined);
  assert.equal(matcher.accept(frame(true), 330).commands[0], undefined);
  assert.equal(matcher.accept(frame(true), 396).commands[0], 'zoomIn');
  assert.deepEqual(recognitionPlan(parseGestureRules(null, null)), { hands: 1, face: false });
  assert.deepEqual(recognitionPlan([{ ...rules[1], conditions: [mouth] }]), { hands: 0, face: true });
});

test('finger combinations use the same hand even if both detections have the same handedness', () => {
  const conditions = ['index', 'middle'].map((finger) => ({ target: 'rightFingers', finger, action: 'extend' }));
  const rule = { id: 'two', conditions, command: 'nextPage', trigger: 'once', mix: false };
  const matcher = new GestureRuleMatcher([rule]);
  const signals = (side, extended) => ({ side, fingers: recognizeFingers(hand(extended)) });
  const first = signals('right', [0]);
  const mismatched = { hands: [first, signals('right', [1])] };
  assert.deepEqual(matcher.accept(mismatched, 0).commands, []);
  assert.deepEqual(matcher.accept(mismatched, 66).commands, []);
  const correct = { hands: [first, signals('right', [0, 1])] };
  assert.deepEqual(matcher.accept(correct, 132).commands, []);
  assert.deepEqual(matcher.accept(correct, 198).commands, ['nextPage']);

  const bothSides = new GestureRuleMatcher([{ ...rule, conditions: [conditions[0], { ...conditions[1], target: 'leftFingers' }] }]);
  assert.deepEqual(bothSides.accept(correct, 0).commands, []);
  assert.deepEqual(bothSides.accept(correct, 66).commands, []);
  const twoHands = { hands: [first, signals('left', [1])] };
  assert.deepEqual(bothSides.accept(twoHands, 132).commands, []);
  assert.deepEqual(bothSides.accept(twoHands, 198).commands, ['nextPage']);
});

test('recorded MediaPipe landmarks distinguish a tucked thumb, real thumb extension and an open hand', () => {
  const twoFingers = { thumb: 'closed', index: 'open', middle: 'open', ring: 'closed', pinky: 'closed' };
  const fromTriplets = (triplets) => triplets.map(([x, y, z]) => ({ x, y, z }));
  for (const [name, expected] of Object.entries({
    rightVictory: twoFingers,
    leftVictory: twoFingers,
    leftThumbUp: { thumb: 'open', index: 'closed', middle: 'closed', ring: 'closed', pinky: 'closed' },
    leftOpenHand: { thumb: 'open', index: 'open', middle: 'open', ring: 'open', pinky: 'open' },
  })) {
    const { world, image } = recordedFingers[name];
    assert.deepEqual(recognizeFingers(fromTriplets(world), fromTriplets(image)), expected, name);
  }
});

test('finger and hand surface conditions use separate measurements', () => {
  const closed = hand([]);
  assert.equal(recognizeFingers(closed).index, 'closed');
  assert.equal(recognizeFingers(hand([0])).index, 'open');
  assert.equal(recognizeHandSurface(closed, 'right', 1), 'showPalm');
  assert.equal(recognizeHandSurface(hand([0]), 'right', 1), 'showPalm');
  assert.equal(recognizeHandSurface(closed, 'left', 1), 'showBack');
  assert.equal(recognizeHandSurface(closed.map(({ y, z }) => ({ x: 0, y, z })), 'right', 1), undefined);
});

test('face signals distinguish left eye, gaze, mouth shape and timed head motion', () => {
  const tracker = new FaceSignalsTracker();
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  points[33] = { x: 0.3, y: 0.4, z: 0 };
  points[263] = { x: 0.7, y: 0.4, z: 0 };
  points[152] = { x: 0.5, y: 0.75, z: 0 };
  const frame = (now, signals = {}, x = 0.5, y = 0.5) => {
    points[1] = { x, y, z: 0 };
    return tracker.read(points, Object.entries({ jawOpen: 0, ...signals }).map(([categoryName, score]) => ({ categoryName, score })), 1, now);
  };
  assert.equal(frame(0).mouth.mouthClosed, true);
  assert.equal(frame(67, { eyeBlinkLeft: 0.9 }).leftEye.blink, false);
  const blink = frame(133, { eyeLookOutLeft: 0.75, jawOpen: 0.8 });
  assert.equal(blink.leftEye.blink, true);
  assert.equal(blink.rightEye.blink, false);
  assert.equal(blink.leftEye.lookLeft, true);
  assert.equal(blink.mouth.mouthOpen, true);
  assert.equal(frame(200, {}, 0.5, 0.56).head.nod, false);
  assert.equal(frame(300).head.nod, true);
  assert.equal(frame(400, {}, 0.57).head.shake, false);
  assert.equal(frame(480, {}, 0.43).head.shake, false);
  assert.equal(frame(550).head.shake, true);
  points[263].y = 0.54;
  assert.equal(frame(650).head.tiltLeft, true);
  assert.equal(tracker.read(undefined, undefined, 1, 1400), undefined);
  assert.equal(frame(1450).head.shake, false);
});
