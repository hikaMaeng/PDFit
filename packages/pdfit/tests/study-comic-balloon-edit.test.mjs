import assert from 'node:assert/strict';
import { it } from 'node:test';
import sharp from 'sharp';
import { isComicInternalBalloonPanel, parseComicBalloonEdit, readComicBalloonPanel } from '../dist/common/protocol/study-comic/balloonEdit.js';
import { parseComicLayoutPreview } from '../dist/common/protocol/study-comic/production.js';
import { StudyComicModel } from '../dist/front/components/study-comic/model.js';
import { createComicAiJobs } from '../dist/server/study-comic/comicAiJobs.js';

const slots = [
  { box: [35, 40, 160, 160], tail: [174, 204], shape: 'oval' },
  { box: [250, 30, 250, 100], tail: [325, 170], shape: 'oval' },
  { box: [610, 415, 240, 120], tail: [758, 550], shape: 'caption' },
  { box: [650, 680, 240, 120], tail: [775, 825], shape: 'caption' },
];
const narrative = { speaker: 'narrator', text: 'The following morning.' };
const first = { speaker: 'c1', text: 'What changed?', purpose: 'speech' };
const panel = { scene: 'Mira counts the stones.', lesson: 'Count each group.', page: 2, cast: ['c1'], dialogue: [first, narrative] };
const story = { title: 'Counting', background: '', characters: [{ id: 'c1', name: 'Mira', persona: '', appearance: '' }], panels: [panel, panel] };
const direction = { direction: 'Wide shot', balloons: { slots: [{ ...slots[0], slotId: 1 }, { ...slots[2], slotId: 3 }] } };
const page = (number, version) => ({ page: number, panelNumbers: [number], panels: [direction], layout: {
  id: version === 3 ? 'in-wide' : 'wide', version, label: 'Wide', panels: [{ id: 1, width: 550, height: 400, balloonSlots: slots }],
} });
const layout = { pages: [page(1, 2), page(2, 3)] };
const move = { line: 1, speaker: 'c1', slot: 2, purpose: 'thought', forceFit: true };
const edit = { panel: 2, lines: [move] };
const balloonDraft = { pages: [{ panelNumbers: [2], layout: { version: 3, panels: [{ width: 550, height: 400, balloonSlots: slots }] },
  panels: [{ balloons: { slots: [{ ...slots[1], shape: 'cloud', slotId: 2, forceFit: true }, { ...slots[3], slotId: 4 }] } }] }] };
const laterEdit = { panel: 2, lines: [{ ...move, slot: 3 }] };

it('reads the global cut and original dialogue choices from v3 while leaving old previews intact', () => {
  assert.equal(isComicInternalBalloonPanel(layout, 1), false);
  assert.equal(isComicInternalBalloonPanel(layout, 2), true);
  assert.equal(readComicBalloonPanel(layout, 1, panel.dialogue), null);
  assert.deepEqual(readComicBalloonPanel(layout, 2, panel.dialogue), {
    width: 550, height: 400, slots: slots.map(({ box, tail }) => ({ box, tail })),
    lines: [
      { line: 1, speaker: 'c1', slot: 1, purpose: 'speech', forceFit: false },
      { line: 2, speaker: 'narrator', slot: 3, purpose: 'narration', forceFit: false },
    ],
  });
  assert.deepEqual(parseComicLayoutPreview(layout).map(({ layout, panelNumbers }) => [layout.id, panelNumbers]),
    [['wide', [1]], ['in-wide', [2]]]);
  assert.deepEqual(parseComicLayoutPreview(page(1, 2)).map(({ panelNumbers }) => panelNumbers), [[1]]);
});

it('accepts unused positions and rejects mismatched or out-of-order assignments after merging edits', () => {
  assert.deepEqual(parseComicBalloonEdit(edit, story, layout), edit);
  const narrator = { line: 2, speaker: 'narrator', slot: 2, purpose: 'narration', forceFit: false };
  assert.deepEqual(parseComicBalloonEdit({ panel: 2, lines: [narrator, { ...move, slot: 1 }] }, story, layout)?.lines.map(v => v.line), [1, 2]);
  for (const value of [
    { ...edit, panel: 1 }, { ...edit, panel: 3 }, { ...edit, lines: [] }, { ...edit, tailEdit: {} },
    { ...edit, lines: [{ ...move, speaker: 'narrator' }] }, { ...edit, lines: [{ ...move, line: 3 }] },
    { ...edit, lines: [{ ...move, slot: 5 }] }, { ...edit, lines: [{ ...move, slot: 3 }] },
    { ...edit, lines: [move, move] }, { ...edit, lines: [move, narrator] },
    { ...edit, lines: [{ ...narrator, purpose: 'exclamation' }] }, { ...edit, lines: [{ ...move, forceFit: 'true' }] },
  ]) assert.equal(parseComicBalloonEdit(value, story, layout), null, JSON.stringify(value));
  const malformed = structuredClone(layout);
  malformed.pages[1].panels[0].balloons.slots[0].slotId = 2;
  assert.equal(parseComicBalloonEdit(edit, story, malformed), null);
});

it('sends balloon edits to review only with saved v3 art and preserves the old review routes', async () => {
  const id = '11111111-1111-1111-1111-111111111111';
  const nextId = '22222222-2222-2222-2222-222222222222';
  const url = 'http://comics.test';
  const link = { id, kind: 'production', url, filename: 'Book.pdf', revision: 'r1', section: { first: 1, last: 3 } };
  const job = { id, status: 'failed', stage: 'review', artifacts: { storyboard: story, layout, art: { panels: [{ panel: 2 }] } }, error: null };
  const pdfitText = { model: 'test-text' };
  const posts = [];
  const request = async (path, init) => {
    if (init.method === 'GET') return Response.json(job);
    assert.equal(path, `${url}/v1/jobs/${id}/retry`);
    assert.match(init.headers['Idempotency-Key'], /^[a-f0-9]{64}$/);
    posts.push(JSON.parse(init.body));
    return Response.json({ id: nextId }, { status: 202 });
  };
  const server = createComicAiJobs({ jobs: { guard: async (_book, run) => run({}) }, get: async () => ({ revision: 'r1' }),
    comicAiLinks: { latest: async () => link, add: async next => next } }, {}, undefined, request, async () => pdfitText, async () => true);
  const review = value => server.rework(link, url, 'review', 0, value);
  for (const value of [{ marginPanel: 2 }, { panel: 2, lines: [{ line: 1, speaker: 'c1', side: 'right' }] },
    { balloonEdit: { ...edit, panel: 1 } }, { ballot: edit }, { marginPanel: 2, balloonEdit: edit }]) {
    await assert.rejects(review(value), { code: 'script' });
  }
  job.artifacts.art.panels = [];
  await assert.rejects(review({ balloonEdit: edit }), { code: 'script' });
  assert.equal(posts.length, 0);
  job.artifacts.art.panels = [{ panel: 2 }];
  assert.equal((await review({ balloonEdit: edit })).id, nextId);
  assert.deepEqual(posts.at(-1), { from: 'review', balloonEdit: edit, pdfitText, pdfitImage: true });
  const tailEdit = { panel: 1, lines: [{ line: 1, speaker: 'c1', side: 'right' }] };
  await review(tailEdit);
  assert.deepEqual(posts.at(-1), { from: 'review', tailEdit, pdfitText, pdfitImage: true });
  await review({ marginPanel: 1 });
  assert.deepEqual(posts.at(-1), { from: 'review', marginPanel: 1, pdfitText, pdfitImage: true });
});

it('opens the v3 cut at the failed review, submits only changed lines, and still opens legacy tail editing', async t => {
  const task = { id: 'review', stage: 'review', page: 0, reviewPanel: 2, status: 'failed', canRetry: true };
  const job = { id: 'job', kind: 'production', phase: 'failed' };
  const record = { revision: 'r1', draft: story, published: null };
  const pipeline = { id: job.id, kind: job.kind, artifacts: { storyboard: story, layout }, tasks: [task,
    { id: 'art', stage: 'image', page: 2, status: 'done' }] };
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('/saved?')) return Response.json({ record, job, progress: null });
    if (url.includes('/freshness?')) return Response.json({ stale: false });
    if (url.includes('/pipeline/rework?')) {
      sent.push(JSON.parse(init.body));
      return Response.json({ code: 'changed' }, { status: 409 });
    }
    if (url.includes('/pipeline?')) return Response.json(pipeline);
    throw Error('Unexpected call to ' + url);
  });
  const model = new StudyComicModel();
  try {
    model.show({ folder: '', filename: 'Book.pdf' }, { key: 's', first: 1, last: 3, title: 'Counting' }, 'en');
    await new Promise(setImmediate);
    model.toggleStages();
    await new Promise(setImmediate);
    model.editStage('review');
    assert.equal(model.stageEditor.value.panel, 2);
    assert.equal(model.stageEditor.value.lines[1].purpose, 'narration');
    await model.rework(task, true);
    assert.deepEqual(sent, []);
    model.updateStageValue(['lines', 0, 'slot'], 2);
    model.updateStageValue(['lines', 0, 'purpose'], 'thought');
    model.updateStageValue(['lines', 0, 'forceFit'], true);
    await model.rework(task, true);
    assert.deepEqual(sent, [{ from: job.id, stage: 'review', page: 0, revision: 'r1', value: { balloonEdit: edit } }]);
    model.setReviewPanel(1);
    assert.deepEqual(model.stageEditor.value, { panel: 1, sides: ['', ''] });
    model.updateStageValue(['sides', 0], 'right');
    await model.rework(task, true);
    assert.deepEqual(sent.at(-1).value, { panel: 1, lines: [{ line: 1, speaker: 'c1', side: 'right' }] });

    pipeline.balloonDraft = balloonDraft;
    model.toggleStages();
    model.toggleStages();
    await new Promise(setImmediate);
    model.editStage('review');
    assert.deepEqual(model.stageEditor.value.lines.map(({ slot, purpose, forceFit }) => [slot, purpose, forceFit]),
      [[2, 'thought', true], [4, 'narration', false]]);
    assert.equal(model.pipeline.artifacts.layout.pages[1].panels[0].balloons.slots[0].slotId, 1);
    await model.rework(task, true);
    assert.equal(sent.length, 2);
    model.updateStageValue(['lines', 0, 'slot'], 3);
    await model.rework(task, true);
    assert.deepEqual(sent.at(-1), { from: job.id, stage: 'review', page: 0, revision: 'r1', value: { balloonEdit: laterEdit } });
  } finally { model.close(); }
});

it('uses a failed review’s saved slots for one further edit while layout results and publication use only public artifacts', async () => {
  const id = '11111111-1111-1111-1111-111111111111';
  const nextId = '22222222-2222-2222-2222-222222222222';
  const url = 'http://comics.test';
  const link = { id, kind: 'production', url, filename: 'Book.pdf', revision: 'r1', section: { first: 1, last: 3 } };
  const pages = layout.pages.map(({ page, layout, panelNumbers }) => ({ page, layoutId: layout.id, panelNumbers, width: 12, height: 10 }));
  const job = { id, balloonDraft, status: 'failed', stage: 'review', artifacts: { storyboard: story, layout,
    art: { panels: [{ panel: 2 }] }, assemble: { pages } }, error: null };
  const png = await sharp({ create: { width: 12, height: 10, channels: 3, background: '#427185' } }).png().toBuffer();
  const posts = [];
  const downloads = [];
  const stored = [];
  const request = async (path, init) => {
    if (init.method === 'POST') {
      posts.push(JSON.parse(init.body));
      return Response.json({ id: nextId }, { status: 202 });
    }
    if (path === `${url}/v1/jobs/${id}`) return Response.json(job);
    const pageNumber = Number(path.split('/').at(-1));
    assert.equal(path, `${url}/v1/jobs/${id}/pages/${pageNumber}`);
    downloads.push(pageNumber);
    return new Response(png);
  };
  let locked = false;
  const server = createComicAiJobs({ jobs: { guard: async (_book, run) => {
    locked = true;
    try { return await run({}); } finally { locked = false; }
  } }, get: async () => ({ revision: 'r1' }),
    comicAiLinks: { latest: async () => link, add: async next => next, imported: async () => {} },
    save: async (_link, _revision, _source, _story, published) => { assert.deepEqual(published.storyboard.assembledPages, pages); return 'r2'; },
    saveAssembledPage: async (_link, page, bytes) => { assert.deepEqual(bytes, png); stored.push(page); },
  }, { comicAiUrl: async () => url }, undefined, (...args) => {
    assert.equal(locked, false, 'ComicAI network requests must run outside the publication transaction');
    return request(...args);
  });
  const pipeline = await server.pipeline(link);
  assert.deepEqual(pipeline.balloonDraft, balloonDraft);
  assert.deepEqual(pipeline.artifacts.layout, layout);
  assert.deepEqual((await server.result(link, url, 'layout', 0)).value, layout);
  assert.deepEqual(downloads, []);
  assert.equal(parseComicBalloonEdit(laterEdit, story, layout), null);
  assert.equal((await server.rework(link, url, 'review', 0, { balloonEdit: laterEdit })).id, nextId);
  assert.deepEqual(posts, [{ from: 'review', balloonEdit: laterEdit }]);
  job.status = 'succeeded';
  job.stage = 'assemble';
  assert.equal((await server.pipeline(link)).balloonDraft, undefined);
  await assert.rejects(server.rework(link, url, 'review', 0, { balloonEdit: laterEdit }), { code: 'script' });
  assert.equal((await server.latest(link)).phase, 'done');
  assert.deepEqual(downloads.sort(), [1, 2]);
  assert.deepEqual(stored, [1, 2]);
});
