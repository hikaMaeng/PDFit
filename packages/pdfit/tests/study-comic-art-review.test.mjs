import assert from 'node:assert/strict';
import { it } from 'node:test';
import sharp from 'sharp';
import { reviewComicArt, selectComicArt } from '../dist/server/study-comic/artReview.js';

const signal = new AbortController().signal;
const missing = { action: 'missing', prop: 'missing', observation: 'A still portrait.', correction: 'Show both hands moving the glass tray.' };
const visible = { action: 'visible', prop: 'visible', observation: 'Hands tilt a tray.', correction: '' };
const original = Buffer.from('first');
const repaired = Buffer.from('second');

it('asks the vision model to inspect the real artwork and rejects an unusable verdict', async () => {
  const image = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } }).png().toBuffer();
  const panel = { scene: 'Two hands tilt a glass tray.', lesson: 'Compare the two paths.', figureLabels: ['Path A', 'Path B'] };
  const endpoint = { model: 'vision', baseUrl: 'http://test/v1' };
  let verdict = missing;
  const inspect = async (_url, init) => {
    const { messages } = JSON.parse(init.body);
    assert.match(messages[0].content, /inspect the depicted relationship/);
    assert.deepEqual(JSON.parse(messages[1].content[0].text),
      { scene: panel.scene, lesson: panel.lesson, externalLabels: panel.figureLabels, cast: [] });
    assert.match(messages[1].content[1].image_url.url, /^data:image\/png;base64,/);
    return Response.json({ choices: [{ message: { content: JSON.stringify(verdict) }, finish_reason: 'stop' }] });
  };
  assert.deepEqual(await reviewComicArt(inspect, endpoint, panel, image, signal), missing);
  verdict = { ...missing, correction: '' };
  await assert.rejects(reviewComicArt(inspect, endpoint, panel, image, signal), { code: 'image' });
  const pictures = [];
  const repaired = async (url, init) => {
    const { messages } = JSON.parse(init.body);
    pictures.push(messages[1].content[1].image_url.url);
    if (pictures.length === 2) {
      assert.match(messages[0].content, /previous verdict/);
      verdict = visible;
    }
    return inspect(url, init);
  };
  assert.deepEqual(await reviewComicArt(repaired, endpoint, panel, image, signal), visible);
  assert.equal(pictures.length, 2);
  assert.equal(pictures[0], pictures[1]);
});

it('reviews the action and physical props while leaving a separately rendered plot to the reader', async () => {
  const image = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'blue' } }).png().toBuffer();
  const panel = { scene: 'Mira tilts the glass tray beside a graph with a jump.', cast: ['c1'],
    lesson: 'Compare positions.', figureLabels: ['x', 'y'],
    plot: { title: 'Continuous and discontinuous paths', quote: 'source evidence', series: [{ name: 'a', segments: [[[0, 0], [1, 1]]] }] } };
  const characters = [{ id: 'c1', name: 'Mira', appearance: 'Red jacket' }];
  const noTray = { action: 'visible', prop: 'missing', observation: 'Mira gestures with empty hands.', correction: 'Place a glass tray in her hands.' };
  const inspect = async (_url, init) => {
    const { messages } = JSON.parse(init.body);
    assert.match(messages[0].content, /missing physical object or the wrong action as missing/);
    assert.doesNotMatch(messages[0].content, /if both curves are joined/i);
    assert.deepEqual(JSON.parse(messages[1].content[0].text),
      { scene: panel.scene, cast: characters, separatePlotTitle: panel.plot.title });
    return Response.json({ choices: [{ message: { content: JSON.stringify(noTray) }, finish_reason: 'stop' }] });
  };
  assert.deepEqual(await reviewComicArt(inspect, { model: 'vision', baseUrl: 'http://test/v1' }, panel, image, signal, characters), noTray);
});

it('keeps the first acceptable drawing, and redraws at most once for a missing action', async () => {
  const checkpoints = [];
  const draws = [];
  const draw = async (correction) => { draws.push(correction); return correction ? repaired : original; };
  const save = async ({ image, round, review }) => checkpoints.push([image, round, review]);
  assert.equal(await selectComicArt(null, draw, async (image) => image === original ? missing : visible, save, signal), repaired);
  assert.deepEqual(draws, [undefined, missing.correction]);
  assert.deepEqual(checkpoints.map(([,round, review]) => [round,review]), [[1,undefined],[1,missing],[2,undefined],[2,visible]]);
  await assert.rejects(selectComicArt({ image: repaired, round: 2, review: missing }, () => assert.fail(),
    () => assert.fail(), () => assert.fail(), signal), { code: 'image' });
});

it('reuses a saved candidate after a review outage and stops before another draw on cancellation', async () => {
  const pending = { image: original, round: 1 };
  assert.equal(await selectComicArt(pending, () => assert.fail(), async () => visible, async () => {}, signal), original);
  const controller = new AbortController();
  await assert.rejects(selectComicArt({ image: original, round: 1 }, () => assert.fail(),
    async () => { controller.abort(); return missing; }, () => assert.fail(), controller.signal), { name: 'AbortError' });
});
