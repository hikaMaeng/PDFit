import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import sharp from 'sharp';
import { createStudyComicRouter } from '../dist/server/study-comic/router.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { Pool } from 'pg';
import { createStudyComicStore, createStudyEducationStore } from '../dist/server/postgres/index.js';

const database = process.env.PDFIT_TEST_DATABASE_URL;

it('preserves published images across draft edits, and stores ordered profiles with multiple photos', { skip: !database }, async () => {
  const schema = `study_comic_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: database });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new Pool({ connectionString: database, options: `-c search_path=${schema},public` });
  try {
    await pool.query('CREATE TABLE books (folder TEXT NOT NULL, filename TEXT NOT NULL, PRIMARY KEY (folder, filename))');
    await pool.query('INSERT INTO books VALUES ($1, $2)', ['test', 'book.pdf']);
    const comic = createStudyComicStore(pool);
    const education = createStudyEducationStore(pool);
    await Promise.all([comic.ensureSchema(), education.ensureSchema()]);
    const first = await education.get();
    assert.deepEqual(first.characters.slice(0, 2).map(({ name }) => name), ['아스나', '키리토']);
    const newId = await education.saveCharacter({ name: 'Test actor', importance: 101, persona: 'Learner', appearance: '' });
    const one = await education.addPhoto(newId, Buffer.from([1]));
    const two = await education.addPhoto(newId, Buffer.from([2]));
    assert.deepEqual((await education.get()).characters[0].photos, [one, two]);
    assert.deepEqual(await education.photo(newId, two), Buffer.from([2]));
    await education.setBackground('New world');
    await education.ensureSchema();
    assert.equal((await education.get()).background, 'New world');
    assert.equal((await education.get()).characters.length, first.characters.length + 1);
    assert.equal(await education.removePhoto(first.characters[0].id, one), false);
    assert.equal(await education.removeCharacter(newId), true);
    assert.equal(await education.photo(newId, two), null);

    const book = { folder: 'test', filename: 'book.pdf', key: '0' };
    const story = { title: 'Original', characters: [], background: '', panels: [] };
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x5c, 0x00]);
    const revOne = await comic.save(book, null, 'source', story);
    assert.deepEqual(await comic.publishedSections(book), []);
    assert.equal(await comic.save(book, null, 'source', story), null);
    const publishedRev = await comic.save(book, revOne, 'source', story, { storyboard: story, images: [pngBytes] });
    assert.deepEqual(await comic.publishedSections(book), [book.key]);
    assert.deepEqual(await comic.publishedSections({ ...book, filename: 'other.pdf' }), []);
    assert.deepEqual(await comic.image(book, publishedRev, 0), pngBytes);
    const edited = { ...story, title: 'Edited' };
    const revision = await comic.save(book, publishedRev, 'new-source', edited);
    const record = await comic.get(book);
    assert.equal(record.imageRevision, publishedRev);
    assert.deepEqual(await comic.image(book, publishedRev, 0), pngBytes);
    assert.equal(record.draft.title, 'Edited');
    assert.equal(record.published.title, 'Original');
    assert.equal(record.publishedSource, 'source');
    assert.deepEqual(await comic.image(book, revision, 0), pngBytes);
    assert.equal(await comic.remove(book, publishedRev), false);
    assert.equal(await comic.remove(book, revision), true);
    assert.equal(await comic.get(book), null);
    assert.deepEqual(await comic.publishedSections(book), []);

    const section = { key: book.key, title: 'Recovery', first: 1, last: 1 };
    const input = { book, section, version: 'v1', source: 'source', revision: null, language: 'ko', settings: null };
    const job = await comic.jobs.enqueue(input);
    assert.equal(await comic.jobs.run('llm', 1, async () => {}), 'worked');
    assert.deepEqual((await comic.jobs.tasks([job.id])).map(({ status }) => status), ['running']);
    const resumed = createStudyComicStore(pool);
    await resumed.ensureSchema();
    assert.equal(await resumed.jobs.run('llm', 1, async (claimed, client) => {
      assert.equal(claimed.stage, 'summary');
      await resumed.jobs.finishLlm(client, claimed, 'summary', { pages: [], value: {} });
    }), 'worked');
    assert.deepEqual((await comic.jobs.tasks([job.id])).map(({ stage, status }) => [stage, status]), [
      ['summary', 'done'], ['objectives', 'queued'],
    ]);
    await resumed.jobs.cancel(job.id, true);
    const draft = { ...story, panels: [{}] };
    const imageJob = await resumed.jobs.enqueue(input, draft);
    assert.equal(await resumed.jobs.run('image', 2, async () => {}), 'worked');
    assert.equal(await comic.jobs.run('image', 2, async () => assert.fail('An unconfirmed image request must not be repeated')), 'idle');
    assert.equal((await comic.jobs.list([imageJob.id]))[0].phase, 'failed');

    const legacy = randomUUID();
    const storedDraft = await comic.get(book);
    await pool.query(`INSERT INTO study_comic_jobs
      (id, folder, filename, section_key, section, version, source, revision, language, phase, running, script_skipped, done, total, images)
      VALUES ($1,'test','book.pdf','0',$2,'v1','source',$3,'ko','images',true,false,1,3,$4)`,
    [legacy, section, storedDraft.revision, [pngBytes]]);
    await resumed.ensureSchema();
    await resumed.ensureSchema();
    const migrated = await resumed.jobs.tasks([legacy], false, true);
    assert.deepEqual(migrated.map(({ stage, page, status }) => [stage, page, status]), [
      ['storyboard', 0, 'done'], ['image', 1, 'done'], ['image', 2, 'failed'], ['image', 3, 'queued'],
    ]);
    const received = await pool.query("SELECT image FROM study_comic_tasks WHERE job_id=$1 AND stage='image' AND page=1", [legacy]);
    assert.deepEqual(received.rows[0].image, pngBytes);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});

it('persists each checkpoint, resumes a cancelled page and redoes only downstream work', { skip: !database }, async () => {
  const schema = `study_comic_pipeline_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: database });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new Pool({ connectionString: database, options: `-c search_path=${schema},public` });
  let server;
  const controllers = [];
  try {
    await pool.query('CREATE TABLE books (folder TEXT NOT NULL, filename TEXT NOT NULL, PRIMARY KEY (folder, filename))');
    await pool.query("INSERT INTO books VALUES ('test','queue.pdf')");
    const store = createStudyComicStore(pool);
    await store.ensureSchema();
    const stages = ['summary', 'objectives', 'scenario', 'visuals', 'storyboard'];
    const generationStages = ['summary', 'objectives', 'scenario', 'scenario', 'scenario', 'visuals', 'storyboard'];
    const sections = ['Primary section', 'Independent section'].map((title, index) => ({
      key: String(index), title, first: index + 1, last: index + 1,
    }));
    const character = { id: 'ref', name: 'Test Guide', persona: 'A guide', appearance: 'Red coat', importance: 1, photos: [] };
    const pages = (key) => [{ page: Number(key) + 1, text: 'A source sentence.' }];
    let snapshots = 0;
    let sourceAvailable = true;
    let sourceSuffix = '';
    const source = {
      section: async ({ key }) => sections[Number(key)],
      snapshot: async ({ key }) => {
        snapshots++;
        if (!sourceAvailable) throw new Error('The original OCR is unavailable');
        return { section: sections[Number(key)], pages: pages(key), version: 'v1', hash: `source-${key}${sourceSuffix}` };
      },
      context: async (book, selected) => ({ pages: selected, outline: sections, preface: [{ title: 'Preface', pages: pages(book.key) }] }),
      commit: async (book, _snapshot, action) => action(pages(book.key)),
    };
    function deferred() {
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      controllers.push(resolve);
      return { promise, resolve };
    }
    const summaryStarted = deferred();
    const releaseSummary = deferred();
    const parallelImages = deferred();
    const releasePageTwo = deferred();
    const releasePageOne = deferred();
    const pageOneCancelled = deferred();
    const scripts = [];
    const copyedits = [];
    const images = [];
    const visions = [];
    let failThird = true;
    let missingBalloon = false;
    let missingReviewReplies = 2;
    let rejectPanelTwo = false;
    const png = await sharp(Buffer.from(`<svg width="400" height="400" xmlns="http://www.w3.org/2000/svg">
      <rect width="400" height="400" fill="#6789ab"/>
      <ellipse cx="170" cy="115" rx="94" ry="48" fill="white" stroke="#15161a" stroke-width="4"/>
    </svg>`)).png().toBuffer();
    const request = async (url, init) => {
      const payload = JSON.parse(init.body);
      if (String(url).endsWith('/chat/completions')) {
        if (payload.model === 'vision') {
          const [slots, picture] = payload.messages[1].content;
          assert.ok(picture.image_url.url.startsWith('data:image/png;base64,'));
          if (payload.messages[0].content.startsWith('Compare one actual wordless comic panel')) {
            if (rejectPanelTwo && slots.text.includes('Panel-2') && !slots.text.includes('revised action')) return Response.json({ choices: [{ message: { content: JSON.stringify({
              action: 'visible', prop: 'missing', observation: 'The hand is visible but the diagram is missing.', correction: 'Draw the diagram.',
            }) }, finish_reason: 'stop' }] });
            if (missingReviewReplies && slots.text.includes('Panel-2 new framing')) {
              missingReviewReplies--;
              return Response.json({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] });
            }
            return Response.json({ choices: [{ message: { content: JSON.stringify({
              action: 'visible', prop: 'not_required', observation: 'The guide raises a hand.', correction: '',
            }) }, finish_reason: 'stop' }] });
          }
          visions.push(JSON.parse(slots.text));
          const box = missingBalloon ? null : [260, 220, 590, 355];
          return Response.json({ choices: [{ message: { content: JSON.stringify({
            balloons: [{ line: 1, box, clearInk: false }],
          }) }, finish_reason: 'stop' }] });
        }
        const context = JSON.parse(payload.messages[1].content);
        if (context.assignment === 'copyedit') {
          copyedits.push(context);
          return Response.json({ choices: [{ message: { content: '{"edits":[]}' }, finish_reason: 'stop' }] });
        }
        const page = context.section === sections[0].title ? 1 : 2;
        scripts.push(context);
        if (context.stage === 'summary' && page === 1) {
          summaryStarted.resolve();
          await releaseSummary.promise;
        }
        const line = { speaker: 'c1', text: 'A line.' };
        const panel = (index) => ({ scene: `${context.section} Panel-${index}`, lesson: 'A source sentence.', page, cast: ['c1'], dialogue: [line] });
        const responses = {
          summary: { position: 'Book context', items: [{ page, text: 'Fact from the book' }] },
          objectives: { items: [{ page, goal: 'Explain the example', misconception: 'Assume the wrong condition', check: 'Give an example' }] },
          scenario: { scenes: [{ page, action: 'Open the notebook', dialogue: [line] }, { page, action: 'Try an example', dialogue: [line] },
            { page, action: 'Check the result', dialogue: [line] }],
            evidence: [{ objective: 1, scene: 2, source: 1, line: 0 }] },
          visuals: { items: [] },
          storyboard: { title: context.section, panels: [panel(1), panel(2), panel(3)] },
        };
        const output = context.assignment === 'critique' ? { notes: [] } : responses[context.stage];
        return Response.json({ choices: [{ message: { content: JSON.stringify(output) }, finish_reason: 'stop' }] });
      }
      const number = Number(/Panel-(\d+)/.exec(payload.prompt)?.[1]);
      images.push({ number, prompt: payload.prompt });
      if (images.length === 2) parallelImages.resolve();
      if (images.length <= 2 && number === 1) {
        await Promise.race([releasePageOne.promise, new Promise((_, reject) => {
          const abort = () => { pageOneCancelled.resolve(); reject(init.signal.reason); };
          if (init.signal.aborted) abort();
          else init.signal.addEventListener('abort', abort, { once: true });
        })]);
      } else if (images.length <= 2 && number === 2) {
        await releasePageTwo.promise;
      }
      if (number === 3 && failThird) {
        failThird = false;
        return Response.json({ error: true }, { status: 422 });
      }
      return Response.json({ data: [{ b64_json: png.toString('base64') }] });
    };
    const app = express();
    app.use(express.json());
    app.use('/comic', createStudyComicRouter({
      store, education: { get: async () => ({ background: '', characters: [character] }) },
      resolveScriptModel: async () => ({ baseUrl: 'http://example.test/v1', model: 'text' }),
      resolveVisionModel: async () => ({ baseUrl: 'http://example.test/v1', model: 'vision' }),
      resolveImageModel: async () => ({ baseUrl: 'http://example.test/v1', model: 'image' }), request,
    }, source));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/comic`;
    const query = (key = 0) => `folder=test&filename=queue.pdf&key=${key}`;
    const post = (address, body) => fetch(address, { method: 'POST',
      ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    const requestJob = (key, mode = 'initial', revision = null, storyboard) => post(`${url}?${query(key)}`,
      { mode, revision, storyboard, language: 'ko' });
    const tasks = async (job) => (await fetch(`${url}/tasks?ids=${job.id}`)).json();
    const pipeline = async () => (await fetch(`${url}/pipeline?${query()}`)).json();
    const saved = async () => (await fetch(`${url}/saved?${query()}`)).json();
    const accepted = async (result) => {
      const response = await result;
      const data = await response.json();
      assert.equal(response.status, 202, JSON.stringify(data));
      return data;
    };
    async function waitFor(promise) {
      let timer;
      try {
        return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Queue stage did not run')), 8000); })]);
      } finally { clearTimeout(timer); }
    }
    async function terminal(job, expected = 'done') {
      for (let tryNumber = 0; tryNumber < 160; tryNumber++) {
        const [row] = await store.jobs.list([job.id]);
        if (!['script', 'images'].includes(row.phase)) {
          assert.equal(row.phase, expected, JSON.stringify(await tasks(job)));
          return row;
        }
        await delay(30);
      }
      assert.fail('The job did not finish');
    }

    const first = await accepted(requestJob(0));
    await waitFor(summaryStarted.promise);
    const [summary] = await tasks(first);
    assert.deepEqual((await tasks(first)).map(({ stage, status }) => [stage, status]), [['summary', 'running']]);
    const taskPreview = (task, part = 'result') => fetch(`${url}/tasks/${task.id}/${part}`);
    assert.equal((await taskPreview(summary)).status, 404);
    assert.equal(scripts[0].outline.length, 2);
    assert.equal(scripts[0].preface[0].title, 'Preface');
    const independent = await accepted(requestJob(1));
    assert.equal((await requestJob(1)).status, 409);
    const [independentSummary] = await tasks(independent);
    assert.equal(independentSummary.status, 'queued');
    const activeEditor = await fetch(`${url}/editor?${query(1)}`);
    assert.equal(activeEditor.status, 200);
    assert.equal((await activeEditor.json()).revision, null);
    const unconfirmedSave = new FormData();
    unconfirmedSave.append('edit', JSON.stringify({
      revision: null, storyboard: { title: 'Active draft', panels: [] }, pages: [], language: 'ko',
    }));
    const busySave = await fetch(`${url}/editor?${query(1)}`, { method: 'POST', body: unconfirmedSave });
    assert.equal(busySave.status, 409);
    assert.deepEqual(await busySave.json(), { code: 'busy' });
    assert.equal((await fetch(`${url}/tasks/${independentSummary.id}`, { method: 'DELETE' })).status, 200);
    const cancelled = await terminal(independent, 'cancelled');
    assert.equal(cancelled.resumable, true);
    assert.equal(cancelled.hasCheckpoints, false);
    assert.equal((await tasks(independent)).length, 1);
    assert.equal(summary.canRetry, false);

    releaseSummary.resolve();
    await waitFor(parallelImages.promise);
    const initial = await tasks(first);
    assert.deepEqual(initial.slice(0, 5).map(({ stage, status }) => [stage, status]), stages.map((stage) => [stage, 'done']));
    const visible = (await pipeline()).artifacts;
    for (const task of initial.filter(task => stages.includes(task.stage))) {
      const result = await (await taskPreview(task)).json();
      assert.deepEqual(result, { stage: task.stage, value: visible[task.stage] });
    }
    assert.equal(visible.summary.pages, undefined);
    const queuedImages = initial.filter(({ stage }) => stage === 'image');
    assert.deepEqual(queuedImages.map(({ status }) => status), ['running', 'running', 'queued']);
    assert.equal(initial.some(({ stage }) => stage === 'lettering'), false);
    assert.deepEqual(images.map(({ number }) => number).sort(), [1, 2]);
    assert.equal((await saved()).record.published, null);
    assert.equal((await fetch(`${url}/tasks/${queuedImages[0].id}`, { method: 'DELETE' })).status, 200);
    await waitFor(pageOneCancelled.promise);
    releasePageTwo.resolve();
    const failed = await terminal(first, 'failed');
    assert.equal(failed.done, 1);
    assert.equal(failed.hasCheckpoints, true);
    const imageState = (await pipeline()).tasks.filter(({ stage }) => stage === 'image');
    assert.deepEqual(imageState.map(({ status, canRetry }) => [status, canRetry]), [['cancelled', true], ['done', false], ['failed', true]]);
    assert.equal((await saved()).record.published, null);
    assert.deepEqual(scripts.map(({ stage }) => stage), generationStages);
    assert.equal(copyedits.length, 1);
    assert.equal(copyedits[0].panels.length, 3);

    assert.equal((await taskPreview(imageState[0], 'art')).status, 404);
    const imageResponse = await taskPreview(imageState[1], 'art');
    assert.equal(imageResponse.headers.get('content-type'), 'image/png');
    assert.ok((await imageResponse.arrayBuffer()).byteLength);
    const lettered = (await tasks(first)).find(task => task.stage === 'lettering' && task.page === 2);
    const placed = await (await taskPreview(lettered)).json();
    assert.equal(placed.panel.dialogue[0].text, 'A line.');
    assert.equal(placed.panel.balloons.length, 1);
    assert.equal((await taskPreview(lettered, 'art')).status, 200);

    await accepted(post(`${url}/tasks/${imageState[2].id}/retry`));
    await terminal(first, 'cancelled');
    const partial = await saved();
    assert.equal(partial.record.published, null);
    assert.equal(partial.job.done, 2);
    await accepted(requestJob(0, 'resume', partial.record.revision));
    assert.equal((await terminal(first)).done, 3);
    assert.deepEqual(images.slice(3).map(({ number }) => number), [3, 1]);
    assert.equal(scripts.length, generationStages.length);
    const beforeRead = snapshots;
    const published = await saved();
    assert.equal(snapshots, beforeRead);
    assert.equal(published.record.published.title, sections[0].title);
    assert.equal(published.record.published.panels[0].balloons.length, 1);
    const redo = (from, stage, revision, extras = {}) => post(`${url}/pipeline/rework?${query()}`, { from, stage, revision, ...extras });

    const pageRedo = await accepted(redo(first.id, 'image', published.record.revision, { page: 2, value: 'Primary section Panel-2 new framing' }));
    const redoReading = await saved();
    assert.equal((await fetch(`${url}/image/1?${query()}&revision=${redoReading.record.imageRevision}`)).status, 200);
    assert.equal((await terminal(pageRedo, 'failed')).error, 'image');
    const drawCount = images.length;
    const savedCandidate = await pool.query("SELECT image IS NOT NULL AS pixels, art_review->>'round' AS round FROM study_comic_tasks WHERE job_id=$1 AND stage='image' AND page=2", [pageRedo.id]);
    assert.deepEqual(savedCandidate.rows, [{ pixels: true, round: '1' }]);
    assert.equal((await (await fetch(`${url}/editor?${query()}`)).json()).pages[1].candidate, undefined);
    await accepted(requestJob(0, 'resume', redoReading.record.revision));
    assert.equal((await terminal(pageRedo)).done, 3);
    assert.equal(images.length, drawCount);
    assert.deepEqual((await tasks(pageRedo)).map(({ stage, page }) => [stage, page]), [['image', 2], ['lettering', 2]]);
    assert.deepEqual((await saved()).record.published.panels[0].balloons, published.record.published.panels[0].balloons);
    assert.match(images[5].prompt, /new framing/);
    assert.equal(scripts.length, generationStages.length);
    assert.equal((await taskPreview(imageState[1], 'art')).status, 404);
    assert.equal((await taskPreview(lettered, 'art')).status, 404);
    assert.deepEqual((await (await taskPreview(summary)).json()).value, visible.summary);
    const reviewTasks = await (await fetch(`${url}/tasks?ids=${pageRedo.id}&review=${pageRedo.id}`)).json();
    assert.ok(reviewTasks.some(task => task.stage === 'summary' && task.status === 'done'));
    const previous = await pipeline();
    assert.equal(previous.artifacts.summary.pages, undefined);
    assert.equal(previous.artifacts.summary.position, 'Book context');
    const bad = await redo(pageRedo.id, 'objectives', (await saved()).record.revision, { value: { items: [] } });
    assert.equal(bad.status, 409);
    assert.equal((await pipeline()).id, pageRedo.id);
    const editedObjectives = { items: [{ page: 1, goal: 'My edited goal', misconception: 'Wrong idea', check: 'Explain it' }] };
    const edited = await accepted(redo(pageRedo.id, 'objectives', (await saved()).record.revision, { value: editedObjectives }));
    assert.equal((await terminal(edited)).done, 3);
    assert.deepEqual(scripts.slice(generationStages.length).map(({ stage }) => stage), ['scenario', 'scenario', 'scenario', 'visuals', 'storyboard']);
    assert.deepEqual(scripts[generationStages.length].objectives, editedObjectives);
    assert.deepEqual((await tasks(edited)).slice(0, 3).map(({ stage }) => stage), ['scenario', 'visuals', 'storyboard']);

    const rewrite = await accepted(redo(edited.id, 'visuals', (await saved()).record.revision));
    assert.equal((await terminal(rewrite)).done, 3);
    assert.deepEqual(scripts.slice(12).map(({ stage }) => stage), ['visuals', 'storyboard']);
    const end = await saved();
    const rendered = await accepted(requestJob(0, 'render', end.record.revision, { title: 'Edited', panels: end.record.draft.panels }));
    assert.equal(rendered.scriptSkipped, true);
    assert.equal((await terminal(rendered)).done, 3);
    assert.equal(scripts.length, 14);
    assert.equal((await saved()).record.published.title, 'Edited');
    assert.equal((await pipeline()).artifacts.objectives.items[0].goal, 'My edited goal');
    assert.deepEqual((await tasks(rendered)).map(({ stage }) => stage), ['image', 'image', 'image', 'lettering', 'lettering', 'lettering']);

    sourceAvailable = false;
    const savedDraft = await saved();
    const priorSnapshots = snapshots;
    const redraw = await accepted(requestJob(0, 'render', savedDraft.record.revision));
    assert.equal((await terminal(redraw)).done, 3);
    assert.equal(snapshots, priorSnapshots);
    assert.equal(scripts.length, 14);
    assert.equal((await pipeline()).artifacts.objectives.items[0].goal, 'My edited goal');

    const existing = await saved();
    const generationCalls = images.length;
    // Simulate an image checkpoint saved by the older generator with baked-in balloons.
    await pool.query("UPDATE study_comic_tasks SET composed=FALSE WHERE job_id=$1 AND stage='image' AND page=1", [redraw.id]);
    missingBalloon = true;
    const letteringRedo = await accepted(redo(redraw.id, 'lettering', existing.record.revision, { page: 1 }));
    assert.equal((await terminal(letteringRedo)).done, 3);
    const [rescued] = await tasks(letteringRedo);
    assert.equal(rescued.stage, 'lettering');
    assert.equal(rescued.status, 'done');
    assert.equal(images.length, generationCalls);
    const composed = await saved();
    assert.notEqual(composed.record.imageRevision, existing.record.imageRevision);
    assert.equal(composed.record.published.panels[0].composedLettering, true);
    const editorArt = await fetch(`${url}/editor/art/1?${query()}&revision=${composed.record.revision}`);
    assert.ok((await sharp(Buffer.from(await editorArt.arrayBuffer())).metadata()).height > 400);
    const oldPositions = await (await fetch(`${url}/editor/lettering/1?${query()}`)).json();
    assert.equal(oldPositions.balloons.length, 1);
    const manualPositions = [{ x: 0.25, y: 0.16, width: 0.35, height: 0.22 }];
    const putPositions = (revision, balloons) => fetch(`${url}/editor/lettering/1?${query()}`, { method: 'PUT',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision, balloons, clearInk: false }) });
    assert.equal((await putPositions(composed.record.revision, [{ x: 0.9, y: 0, width: 0.4, height: 0.2 }])).status, 409);
    assert.equal((await putPositions(composed.record.revision, manualPositions)).status, 204);
    assert.equal((await terminal(letteringRedo)).done, 3);
    assert.deepEqual((await saved()).record.published.panels[0].balloons, manualPositions);
    assert.equal(images.length, generationCalls);
    const resultVision = await (await fetch(`${url}/editor/lettering/2?${query()}`)).json();
    assert.equal(resultVision.balloons.length, 1);
    assert.equal(visions.length, 1);

    const latest = await saved();
    const beforeReview = await pool.query("SELECT page,composed,art_review FROM study_comic_tasks WHERE job_id=$1 AND stage='image' ORDER BY page", [letteringRedo.id]);
    assert.equal(beforeReview.rows[1].composed, true);
    assert.ok(beforeReview.rows[1].art_review?.review);
    const retained = [2, 1];
    const reorderForm = new FormData();
    reorderForm.set('edit', JSON.stringify({ revision: latest.record.revision, language: 'ko',
      storyboard: { ...latest.record.draft, panels: retained.map(page => latest.record.draft.panels[page - 1]) },
      pages: retained.map(from => ({ from, upload: false, clearInk: false })) }));
    assert.equal((await fetch(`${url}/editor?${query()}`, { method: 'POST', body: reorderForm })).status, 204);
    const manualJob = (await saved()).job;
    const afterReview = await pool.query("SELECT composed,art_review FROM study_comic_tasks WHERE job_id=$1 AND stage='image' ORDER BY page", [manualJob.id]);
    assert.deepEqual(afterReview.rows, retained.map(page => {
      const { composed, art_review } = beforeReview.rows[page - 1];
      return { composed, art_review };
    }));
    const noAiCalls = scripts.length + images.length + visions.length;
    const openEditor = async () => (await fetch(`${url}/editor?${query(1)}`)).json();
    const draft = await openEditor();
    assert.equal(draft.revision, null);
    assert.deepEqual(draft.draft.panels, []);
    const panel = { scene: '', lesson: '', page: 2, cast: [], dialogue: [] };
    const noImage = { from: null, upload: false, clearInk: true };
    const uploaded = { ...noImage, upload: true };
    async function saveManually(revision, panels, pages, files = []) {
      const body = new FormData();
      body.append('edit', JSON.stringify({ revision, storyboard: { title: 'Handwritten comic', panels }, pages, language: 'ko' }));
      for (const file of files) body.append('image', new Blob([file], { type: 'image/png' }), 'book.png');
      return fetch(`${url}/editor?${query(1)}`, { method: 'POST', body });
    }
    assert.equal((await saveManually(null, [panel], [noImage])).status, 204);
    const handDraft = await openEditor();
    assert.equal(handDraft.draft.panels.length, 1);
    assert.equal(handDraft.pages[0].hasImage, false);
    assert.equal((await saveManually(handDraft.revision, [panel], [uploaded], [Buffer.from('invalid')])).status, 422);
    assert.equal((await saveManually(handDraft.revision, [panel, panel], [uploaded, uploaded], [png, png])).status, 204);
    const publishedManual = await openEditor();
    assert.deepEqual(publishedManual.pages.map(({ hasImage }) => hasImage), [true, true]);
    assert.equal((await saveManually(handDraft.revision, [panel], [noImage])).status, 409);
    const replacement = await sharp(png).negate().png().toBuffer();
    assert.equal((await saveManually(publishedManual.revision, [panel], [{ ...uploaded, from: 2 }], [replacement])).status, 204);
    const one = await openEditor();
    assert.equal(one.draft.panels.length, 1);
    const art = await fetch(`${url}/editor/art/1?${query(1)}&revision=${one.revision}`);
    assert.equal(art.status, 200);
    const content = Buffer.from(await art.arrayBuffer());
    assert.deepEqual(await sharp(content).raw().toBuffer(), await sharp(replacement).raw().toBuffer());
    assert.equal((await saveManually(one.revision, [], [])).status, 204);
    assert.deepEqual((await openEditor()).draft.panels, []);
    assert.equal((await (await fetch(`${url}/saved?${query(1)}`)).json()).record.published, null);
    assert.equal(scripts.length + images.length + visions.length, noAiCalls);

    sourceAvailable = true;
    rejectPanelTwo = true;
    const activeManual = await saved();
    const rejected = await accepted(redo(activeManual.job.id, 'image', activeManual.record.revision,
      { page: 1 }));
    await terminal(rejected, 'failed');
    const editorial = async () => (await fetch(`${url}/editor?${query()}`)).json();
    const preview = await editorial();
    const choice = preview.pages[0].candidate;
    assert.match(choice.observation, /diagram is missing/);
    assert.equal(preview.pages[1].candidate, undefined);
    const previewUrl = (index, attempt, revision) => `${url}/editor/candidate/${index}?${query()}&attempt=${attempt}&revision=${revision}`;
    const pixels = await fetch(previewUrl(1, choice.attempt, preview.revision));
    assert.equal(pixels.status, 200);
    assert.deepEqual(Buffer.from(await pixels.arrayBuffer()), png);
    assert.equal((await fetch(previewUrl(2, choice.attempt, preview.revision))).status, 404);
    const saveChoice = (snapshot, attempt, use, upload = false) => {
      const form = new FormData();
      const pages = [{ from: 1, upload, clearInk: false, candidate: { attempt, use } }, { from: 2, upload: false, clearInk: false }];
      form.set('edit', JSON.stringify({ revision: snapshot.revision, language: 'ko',
        storyboard: { ...snapshot.draft, title: 'Edited after viewing the candidate' }, pages }));
      return fetch(`${url}/editor?${query()}`, { method: 'POST', body: form });
    };
    assert.equal((await saveChoice(preview, choice.attempt, true, true)).status, 422);
    assert.equal((await saveChoice(preview, choice.attempt, false)).status, 204);
    const retainedCandidate = await editorial();
    assert.ok(retainedCandidate.pages[0].candidate);
    assert.notEqual(retainedCandidate.pages[0].candidate.attempt, choice.attempt);
    assert.equal((await fetch(previewUrl(1, choice.attempt, preview.revision))).status, 404);
    assert.equal((await saveChoice(retainedCandidate, choice.attempt, true)).status, 409);
    sourceSuffix = '-edited';
    assert.equal((await saveChoice(retainedCandidate, retainedCandidate.pages[0].candidate.attempt, true)).status, 409);
    sourceSuffix = '';
    const draws = images.length;
    assert.equal((await saveChoice(retainedCandidate, retainedCandidate.pages[0].candidate.attempt, true)).status, 204);
    assert.equal((await saveChoice(retainedCandidate, retainedCandidate.pages[0].candidate.attempt, true)).status, 409);
    const pendingLettering = await saved();
    const adopted = await pool.query("SELECT page,composed,art_review->>'acceptedByEditor' AS adopted FROM study_comic_tasks WHERE job_id=$1 AND stage='image' ORDER BY page", [pendingLettering.job.id]);
    assert.deepEqual(adopted.rows.map(r => r.adopted), ['true', null]);
    assert.equal(adopted.rows[0].composed, true);
    assert.equal((await editorial()).pages[0].candidate, undefined);
    await accepted(requestJob(0, 'resume', pendingLettering.record.revision));
    assert.equal((await terminal(pendingLettering.job)).done, 2);
    const handpicked = (await saved()).record.published;
    assert.equal(handpicked.title, 'Edited after viewing the candidate');
    assert.equal(handpicked.panels[0].composedLettering, true);
    assert.equal(images.length, draws);

    const publishedChoice = await saved();
    const rejectedAgain = await accepted(redo(publishedChoice.job.id, 'image', publishedChoice.record.revision, { page: 1 }));
    await terminal(rejectedAgain, 'failed');
    const redrawEditor = await editorial();
    redrawEditor.draft.panels[0].scene = 'Primary section Panel-2 revised action';
    assert.equal((await saveChoice(redrawEditor, redrawEditor.pages[0].candidate.attempt, false)).status, 204);
    const readyForFreshArt = await saved();
    const beforeDraw = images.length;
    await accepted(requestJob(0, 'resume', readyForFreshArt.record.revision));
    assert.equal((await terminal(readyForFreshArt.job)).done, 2);
    assert.equal(images.length, beforeDraw + 1);
    assert.match(images.at(-1).prompt, /revised action/);
    assert.equal((await saved()).record.published.panels[0].scene, 'Primary section Panel-2 revised action');
  } finally {
    for (const release of controllers) release();
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
