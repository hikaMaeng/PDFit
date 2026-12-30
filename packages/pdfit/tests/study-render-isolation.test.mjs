import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { animateNeuron } from '../dist/front/components/book-bot/robo/motion.js';
import { CarryMotion } from '../dist/front/components/book-bot/robo/carry.js';
import { RoboCardModel } from '../dist/front/model/roboCard.js';
import { scheduleVisiblePoll } from '../dist/front/model/visiblePoll.js';

function install(t, globals) {
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
}

test('background card refresh keeps the same card and avoids loading notifications', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const data = { guides: [], quiz: { level: 2, form: 'spot', retry: false }, pending: 3, reflecting: true, reflectedAt: null };
  let calls = 0;
  const card = new RoboCardModel(path => path, async () => { calls++; return Response.json(data); });
  await card.open();
  const before = card.getVersion();
  const first = card.card;
  t.mock.timers.tick(3000);
  assert.equal(card.loading, false);
  await flush();
  assert.equal(calls, 2);
  assert.equal(card.card, first);
  assert.equal(card.getVersion(), before);
  data.pending++;
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(card.card.guides, first.guides);
  assert.equal(card.getVersion(), before + 1);
  card.close();
  t.mock.timers.tick(3000);
  assert.equal(calls, 3);
});

test('hidden pages stop scheduled reads and deliver a single overdue read on return', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const page = new EventTarget();
  install(t, { document: page });
  const visibility = hidden => { page.hidden = hidden; page.dispatchEvent(new Event('visibilitychange')); };
  let calls = 0;
  scheduleVisiblePoll(() => calls++, 500);
  visibility(true);
  t.mock.timers.tick(3000);
  assert.equal(calls, 0);
  visibility(false);
  t.mock.timers.tick(1);
  assert.equal(calls, 1);
  visibility(true);
  const cancel = scheduleVisiblePoll(() => calls++, 10);
  cancel();
  visibility(false);
  t.mock.timers.tick(1000);
  assert.equal(calls, 1);
});

const joints = ('shadow body tilt head mask gaze eyeL eyeR left right leftFoot rightFoot mouth tongue voice star hearts sleep ' +
  'edge0 edge1 edge2 stem0 stem1 stem2 ring0 ring1 ring2').split(' ');

for (const reduced of [false, true]) test('neuron follows the pointer through idle, speech and touch, reduced=' + reduced, t => {
  const page = new EventTarget();
  const win = new EventTarget();
  const listen = t.mock.method(win, 'addEventListener');
  let draw, gaze, body, ring, reads = 0, now = 0;
  install(t, {
    document: page, window: win, matchMedia: () => ({ matches: reduced }),
    requestAnimationFrame(cb) { draw = cb; return 1; },
    cancelAnimationFrame() { draw = undefined; },
  });
  const robot = animateNeuron({
    dataset: {},
    querySelectorAll: () => joints.map(joint => ({
      dataset: { joint },
      setAttribute(_, value) {
        if (joint === 'gaze') gaze = value.slice(10, -1).split(' ').map(Number);
        if (joint === 'body') body = value;
        if (joint === 'ring1') ring = value;
      },
    })),
    getBoundingClientRect() { reads++; return { left: 50, top: 60, width: 100, height: 100 }; },
  });
  for (const { arguments: [, , options] } of listen.mock.calls) {
    assert.equal(options.capture, true);
    assert.equal(options.passive, true);
  }
  const frame = () => draw(now += 100);
  const send = (type, props) => {
    const event = Object.assign(new Event(type, { cancelable: true }), props);
    assert.equal(win.dispatchEvent(event), true);
    assert.equal(event.cancelBubble, false);
  };
  const left = { identifier: 0, clientX: 0, clientY: 100 };
  const right = { identifier: 1, clientX: 200, clientY: 100 };
  const primary = { pointerType: 'touch', isPrimary: true, ...left };
  frame();
  const initial = { body, ring };
  send('pointermove', { pointerType: 'mouse', ...right });
  frame();
  assert.ok(gaze[0] > 2);
  assert.notEqual(body, initial.body);
  assert.notEqual(ring, initial.ring);
  robot.speak();
  send('pointermove', { pointerType: 'mouse', ...left });
  frame();
  assert.ok(gaze[0] < 0);
  assert.equal(reads, 2);
  reads = 0;
  send('pointerdown', primary);
  send('touchstart', { touches: [left] });
  assert.equal(reads, 0);
  frame();
  assert.equal(reads, 1);
  assert.ok(gaze[0] < -2);
  send('touchstart', { touches: [right, left] });
  send('pointercancel', primary);
  send('pointermove', { pointerType: 'mouse', ...right });
  frame();
  assert.ok(gaze[0] < -3);
  send('touchmove', { touches: [right, { ...left, clientY: 0 }] });
  frame();
  assert.ok(gaze[1] < -1);
  send('touchend', { touches: [right] });
  frame();
  assert.ok(gaze[0] > 1);
  send('touchend', { touches: [] });
  frame();
  assert.ok(Math.abs(gaze[0]) < 1);
  send('touchstart', { touches: [left] });
  frame();
  send('touchcancel', { touches: [] });
  frame();
  frame();
  assert.ok(Math.abs(gaze[0]) < 1);
  send('pointerdown', primary);
  frame();
  assert.ok(gaze[0] < -2);
  send('pointerup', primary);
  send('pointermove', { pointerType: 'mouse', ...right });
  frame();
  assert.ok(gaze[0] > 1);
  send('touchstart', { touches: [left] });
  page.hidden = true;
  page.dispatchEvent(new Event('visibilitychange'));
  page.hidden = false;
  page.dispatchEvent(new Event('visibilitychange'));
  send('pointermove', { pointerType: 'pen', ...left });
  frame();
  frame();
  assert.ok(gaze[0] < -2);
  robot.dispose();
  assert.equal(draw, undefined);
});

test('carrying trails the pointer, lands once and allows another pickup during landing', () => {
  const carry = new CarryMotion();
  carry.drop();
  assert.equal(carry.advance(.04, false), undefined);
  carry.move(120);
  const right = carry.advance(.14, false);
  assert.ok(right.pose.lean > 0 && right.pose.nod < 0 && right.pose.lift > 14);
  assert.ok(right.pose.left > 20 && right.pose.right > 20);
  carry.move(-80);
  const left = carry.advance(.04, false);
  assert.ok(left.pose.lean < 0);
  const reduced = carry.advance(0, true);
  assert.ok(Math.abs(reduced.pose.lean) < Math.abs(left.pose.lean));
  assert.ok(reduced.pose.lift < left.pose.lift);
  carry.drop();
  assert.ok(carry.advance(.08, false).pose.lift > 0);
  carry.drop();
  const impact = carry.advance(.11, false);
  assert.equal(impact.pose.lift, 0);
  assert.ok(impact.squash > .1 && impact.pose.eyeL < .1);
  assert.ok(carry.advance(.11, false).pose.lift > 0);
  carry.move(5);
  assert.equal(carry.advance(.18, false).action, 'carry');
  carry.drop();
  carry.advance(.43, false);
  assert.equal(carry.advance(.04, false), undefined);
  carry.move(6);
  carry.drop();
  assert.ok(carry.advance(.07, false).pose.lift > 0);
});

test('neuron pauses its gesture through a long drag and resumes it or newly arrived speech', t => {
  let draw, now = 0;
  install(t, {
    document: new EventTarget(), window: new EventTarget(), matchMedia: () => ({ matches: false }),
    requestAnimationFrame(cb) { draw = cb; return 1; }, cancelAnimationFrame() {},
  });
  const dataset = {};
  const attrs = {};
  const carry = new CarryMotion();
  const robot = animateNeuron({ dataset, querySelectorAll: () => joints.map(joint => ({
    dataset: { joint }, setAttribute(key, value) { attrs[joint + key] = value; },
  })) }, carry);
  const frame = (ms = 50) => draw(now += ms);
  robot.play();
  frame();
  frame(500);
  const original = dataset.action;
  const before = attrs.bodytransform;
  carry.move(50);
  for (let i = 0; i < 30; i++) frame(500);
  assert.equal(dataset.action, 'carry');
  assert.ok(+attrs.shadowopacity < .4);
  carry.drop();
  frame(190);
  assert.equal(dataset.action, 'land');
  assert.equal(+attrs.shadowopacity, 1);
  frame(240);
  assert.equal(attrs.bodytransform, before);
  frame();
  assert.equal(dataset.action, original);
  carry.move(-30);
  robot.speak();
  frame(200);
  assert.equal(dataset.action, 'carry');
  assert.equal(+attrs.voiceopacity, 0);
  carry.drop();
  frame(450);
  frame();
  assert.equal(dataset.action, 'talk');
  robot.dispose();
});

test('neuron only pauses when hidden and keeps a single loop across motion changes', t => {
  const page = new EventTarget();
  const media = Object.assign(new EventTarget(), { matches: true });
  const frames = new Set();
  let intersect;
  let disconnected = false;
  install(t, {
    document: page, window: new EventTarget(), matchMedia: () => media,
    IntersectionObserver: class {
      constructor(callback) { intersect = isIntersecting => callback([{ isIntersecting }]); }
      observe() {}
      disconnect() { disconnected = true; }
    },
    requestAnimationFrame(cb) { frames.add(cb); return cb; },
    cancelAnimationFrame(cb) { frames.delete(cb); },
  });
  const robot = animateNeuron({ querySelectorAll: () => [] });
  intersect(true);
  assert.equal(frames.size, 1);
  media.matches = false;
  media.dispatchEvent(new Event('change'));
  media.matches = true;
  media.dispatchEvent(new Event('change'));
  assert.equal(frames.size, 1);
  page.hidden = true;
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(frames.size, 0);
  page.hidden = false;
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(frames.size, 1);
  intersect(false);
  assert.equal(frames.size, 0);
  intersect(true);
  robot.dispose();
  assert.equal(frames.size, 0);
  assert.equal(disconnected, true);
});
