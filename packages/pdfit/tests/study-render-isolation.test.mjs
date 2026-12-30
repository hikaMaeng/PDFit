import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { StudyEducationModel } from '../dist/front/components/study-education/model.js';
import { StudyComicModel } from '../dist/front/components/study-comic/model.js';
import { animateNeuron } from '../dist/front/components/book-bot/robo/motion.js';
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

test('study form edits notify only the active editor and ignore unchanged values', () => {
  const model = new StudyEducationModel();
  model.episode = { draft: { title: '', characterIds: [] }, hooks: '' };
  model.draft = { settings: { background: '' } };
  model.setNameForm = { name: '', mode: 'add' };
  model.editEpisode('title', 'new');
  model.editEpisode('title', 'new');
  assert.equal(model.episodeEdit.getVersion(), 1);
  assert.equal(model.characterEdit.getVersion(), 0);
  model.editBackground('forest');
  model.setGenerationCount('4');
  model.changeSetName('name');
  model.setComicAiUrl('https://example.org');
  for (const editor of [model.episodeEdit, model.characterEdit, model.countEdit, model.nameEdit, model.urlEdit]) {
    assert.equal(editor.getVersion(), 1);
  }
  assert.equal(model.getVersion(), 0);
});

test('generation progress leaves the list stable until the episodes are ready', async t => {
  const model = new StudyEducationModel();
  model.selected = 'a';
  model.generation = { id: '1', status: 'running', completed: 0 };
  const next = { ...model.generation };
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.endsWith('/generation')
    ? next : { episodes: [{ id: 'episode' }] }));
  await model.pollGeneration();
  assert.equal(model.generationProgress.getVersion(), 0);
  next.completed = 1;
  await model.pollGeneration();
  assert.equal(model.generationProgress.getVersion(), 1);
  assert.equal(model.getVersion(), 0);
  next.status = 'succeeded';
  await model.pollGeneration();
  assert.equal(model.getVersion(), 1);
  assert.equal(model.episodes[0].id, 'episode');
});

test('comic polling separates identical snapshots, progress, pipeline tasks, edits and job transitions', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const saved = { record: { revision: 'r', published: null }, progress: { stage: 'image' }, error: null,
    job: { id: '1', kind: 'episode', phase: 'image', done: 0 } };
  const pipeline = { tasks: [{ stage: 'image', page: 1, status: 'running' }] };
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.includes('/pipeline') ? pipeline : saved));
  const model = new StudyComicModel();
  t.after(() => model.close());
  model.show({ folder: 'a', filename: 'b.pdf' }, { key: 's', title: 'chapter', first: 1, last: 1 }, 'ko');
  await flush();
  model.toggleStages();
  await flush();
  const view = model.getVersion();
  const stages = model.stageChanges.getVersion();
  const initial = model.status;
  const tick = async () => { t.mock.timers.tick(1500); await flush(); };
  await tick();
  assert.equal(model.status, initial);
  assert.equal(model.progressChanges.getVersion(), 0);
  assert.equal(model.stageChanges.getVersion(), stages);
  saved.job.done++;
  await tick();
  assert.equal(model.progressChanges.getVersion(), 1);
  assert.equal(model.status.record, initial.record);
  assert.equal(model.getVersion(), view);
  pipeline.tasks[0].page++;
  await tick();
  assert.equal(model.stageChanges.getVersion(), stages + 1);
  assert.equal(model.getVersion(), view);
  model.editor = { title: 'draft', panels: [] };
  model.updateTitle('title');
  model.updateTitle('title');
  assert.equal(model.draftChanges.getVersion(), 1);
  assert.equal(model.getVersion(), view);
  saved.job.phase = 'review';
  await tick();
  assert.equal(model.getVersion(), view + 1);
});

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
  const names = 'shadow body tilt head mask gaze eyeL eyeR left right leftFoot rightFoot mouth tongue voice star hearts sleep ' +
    'edge0 edge1 edge2 stem0 stem1 stem2 ring0 ring1 ring2';
  const robot = animateNeuron({
    dataset: {},
    querySelectorAll: () => names.split(' ').map(joint => ({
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
