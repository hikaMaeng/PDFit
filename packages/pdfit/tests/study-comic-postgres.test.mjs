import { once } from 'node:events';
import express from 'express';
import sharp from 'sharp';
import { createStudyEducationRouter } from '../dist/server/study-comic/educationRouter.js';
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
    assert.deepEqual(await comic.outlineSections(book, ''), { published: [], existing: [book.key] });
    assert.equal(await comic.save(book, null, 'source', story), null);
    const publishedRev = await comic.save(book, revOne, 'source', story, { storyboard: story, images: [pngBytes] });
    assert.deepEqual(await comic.outlineSections(book, ''), { published: [book.key], existing: [book.key] });
    assert.deepEqual(await comic.outlineSections({ ...book, filename: 'other.pdf' }, ''), { published: [], existing: [] });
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
    assert.deepEqual(await comic.outlineSections(book, ''), { published: [], existing: [] });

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

it('imports legacy and multi-page comics and keeps the previous edition until every page is valid', { skip: !database }, async () => {
  const schema = 'study_comic_' + randomUUID().replaceAll('-', '');
  const admin = new Pool({ connectionString: database });
  await admin.query('CREATE SCHEMA "' + schema + '"');
  const pool = new Pool({ connectionString: database, options: '-c search_path=' + schema + ',public' });
  const book = { folder: 'test', filename: 'comic.pdf', key: '0' };
  const section = { key: '0', first: 1, last: 1, title: 'Fixture' };
  const assertToken = 'fixture-token';
  const jobs = new Map();
  let setId;
  const readerSummary = 'Reader-supplied overview outside the chapter evidence.';
  const legacyJob = randomUUID();
  const retries = [];
  const firstText = { serverId: 1, modelId: 'a', connectionVersion: 'v1', model: 'first' };
  const laterText = { serverId: 2, modelId: 'b', connectionVersion: 'v2', model: 'later' };
  let selectedText = null;
  const resolveComicAiText = async () => selectedText;
  const downloads = [];
  const renderedPages = new Map();
  const pages = [{ page: 1, text: 'The text of the section.' }];
  const context = { pages, outline: [], preface: [] };
  let calls = 0;
  let server;
  try {
    await pool.query('CREATE TABLE books (folder TEXT NOT NULL, filename TEXT NOT NULL, PRIMARY KEY (folder, filename))');
    await pool.query('INSERT INTO books VALUES ($1, $2)', [book.folder, book.filename]);
    const store = createStudyComicStore(pool);
    const education = createStudyEducationStore(pool);
    await Promise.all([store.ensureSchema(), education.ensureSchema()]);
    const localSet = { name: 'Test set', settings: { background: 'Observation deck', characters: [
      { id: 'a', name: 'Ada', persona: 'Curious', appearance: 'Green scarf' },
      { id: 'b', name: 'Bo', persona: 'Careful', appearance: 'White shirt' },
    ] }, references: [] };
    const outline = { id: 'two-witnesses', family: 'mystery', setup: 'Two accounts differ', turn: 'A third witness appears', payoff: 'Both answer to the witness' };
    const episode = { title: 'Surprise', characterIds: ['a', 'b'], outline, premise: 'The cup is missing', conflict: 'Two accounts differ',
      turningPoint: 'The dent reveals the cup', resolution: 'The owners get it back', adaptationHooks: ['Use the idea as the test'] };
    const character = { id: 'c1', name: 'Learner', persona: 'Curious', appearance: 'Blue shirt' };
    const panel = { scene: 'A learner lifts a cup.', page: 1, lesson: 'Hold the cup.', cast: ['c1'], dialogue: [{ speaker: 'c1', text: 'I can lift it.' }] };
    const story = { title: 'External result', characters: [character], background: 'A table',
      panels: [panel, { ...panel, scene: 'The cup tips.' }] };
    const assembledPages = [{ page: 1, layoutId: 'two-panel', width: 96, height: 128 }];
    const makePage = background => sharp({ create: { width: 96, height: 128, channels: 3, background } }).png().toBuffer();
    const original = await makePage('#6699aa');
    const redrawn = await makePage('#887755');
    localSet.references = Array.from({ length: 24 }, (_, index) => ({ profileId: index < 22 ? 'a' : 'b', image: original.toString('base64') }));
    const request = async (url, init) => {
      calls++;
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + assertToken);
      assert.equal(init.redirect, 'error');
      const target = new URL(url);
      assert.equal(target.origin, 'http://comicai.test');
      if (target.pathname === '/service/v1/episodes/generate') {
        assert.equal(init.method, 'POST');
        assert.ok(new Headers(init.headers).get('Idempotency-Key'));
        const body = JSON.parse(init.body);
        assert.equal(body.count, 1);
        assert.equal(body.language, 'ko');
        assert.deepEqual(body.library.set, { ...localSet, references: [] });
        if (body.library.episodes.length) {
          assert.deepEqual(body.pdfitText, laterText);
          assert.deepEqual(body.usedOutlineIds, [outline.id]);
          assert.deepEqual(body.library.episodes[0].outline, outline);
        } else {
          assert.deepEqual(Object.keys(body).sort(), ['count', 'language', 'library', 'pdfitText']);
          assert.deepEqual(body.pdfitText, firstText);
        }
        const newId = randomUUID();
        jobs.set(newId, { id: newId, kind: 'episode_drafts', status: 'running', stage: 'episode_ideas', artifacts: {} });
        return Response.json({ id: newId }, { status: 202 });
      }
      const match = /^\/service\/v1\/jobs(?:\/([a-z0-9-]+)(.*))?$/.exec(target.pathname);
      assert.ok(match, target.pathname);
      const [, id, operation] = match;
      if (!id) {
        assert.equal(init.method, 'POST');
        const body = JSON.parse(init.body);
        assert.deepEqual(body.pdfitText, laterText);
        assert.deepEqual(body.library.set.settings, localSet.settings);
        assert.equal(body.library.set.name, localSet.name);
        assert.equal(body.library.set.references.length, 20);
        assert.deepEqual(body.library.set.references.slice(0, 4).map(photo => photo.profileId), ['a', 'b', 'a', 'b']);
        assert.deepEqual(body.library.episodes.map(({ id: _id, ...draft }) => draft), [episode]);
        assert.deepEqual(body.input.source.pages, pages);
        assert.match(body.input.source.overview, /Fixture/u);
        assert.ok(body.input.source.overview.includes(readerSummary));
        assert.equal(body.input.language, 'ko');
        assert.deepEqual(Object.keys(body.input).sort(), ['language', 'section', 'source']);
        assert.deepEqual(body.input.section, section);
        assert.equal(body.kind, 'production');
        assert.equal(body.through, 'assemble');
        assert.ok(new Headers(init.headers).get('Idempotency-Key'));
        const newId = randomUUID();
        const job = { id: newId, status: 'queued', stage: 'objectives', artifacts: {}, error: null };
        jobs.set(newId, job);
        return Response.json({ id: newId, status: 'queued' }, { status: 202 });
      }
      if (operation === '/retry') {
        const newId = randomUUID();
        const body = JSON.parse(init.body);
        if (jobs.get(id)?.kind === 'episode_drafts') {
          assert.deepEqual(body, { pdfitText: laterText });
          jobs.set(newId, { id: newId, kind: 'episode_drafts', status: 'succeeded', stage: 'episode_ideas',
            artifacts: { episode_ideas: { episodes: [{ ...episode, id: randomUUID() }] } } });
          return Response.json({ id: newId }, { status: 202 });
        }
        retries.push({ id, body });
        jobs.set(newId, { id: newId, status: 'queued', stage: 'objectives', artifacts: {}, error: null });
        return Response.json({ id: newId, status: 'queued' }, { status: 202 });
      }
      if (id === legacyJob && operation === '/images/1') {
        return new Response(original, { headers: { 'Content-Type': 'image/png' } });
      }
      const rendered = renderedPages.get(id);
      const page = /^\/pages\/([0-9]+)$/.exec(operation);
      if (rendered && page) {
        const png = rendered[Number(page[1]) - 1];
        return png ? new Response(png, { headers: { 'Content-Type': 'image/png' } }) : new Response(null, { status: 404 });
      }
      if (rendered && operation === '/images/12') {
        assert.equal(target.searchParams.get('variant'), 'art');
        return new Response(original, { headers: { 'Content-Type': 'image/png' } });
      }
      if (operation === '/pages/1') {
        downloads.push(id);
        return new Response(retries.length > 1 ? redrawn : original, { headers: { 'Content-Type': 'image/png' } });
      }
      const job = jobs.get(id);
      if (!job) return new Response(null, { status: 404 });
      if (operation === '/cancel') job.status = 'cancelled';
      else assert.equal(operation, '');
      return Response.json(job);
    };
    const app = express();
    app.use(express.json());
    app.use('/education', createStudyEducationRouter(education, assertToken, request, resolveComicAiText));
    app.use('/comic', createStudyComicRouter({ store, education, comicAiToken: assertToken, request, resolveComicAiText }, {
      section: async () => section,
      snapshot: async () => ({ section, pages, version: 'v1', hash: 'source' }),
      context: async () => context,
    }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const root = 'http://127.0.0.1:' + server.address().port;
    const query = new URLSearchParams(book);
    const json = (url, method, content) => fetch(root + url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(content) });
    const setsPath = '/education/library/sets';
    setId = (await (await json(setsPath, 'POST', localSet)).json()).id;
    const otherSet = (await (await json(setsPath, 'POST', { ...localSet, name: 'Empty set' })).json()).id;
    const setPath = setsPath + '/' + setId;
    const list = () => fetch(root + setsPath).then(response => response.json());
    const outlineStatus = () => fetch(root + '/comic/published?' + query).then(response => response.json());
    assert.deepEqual(await outlineStatus(), { published: [], existing: [], comicAiConfigured: false, hasPreparedEpisodes: false });
    assert.equal((await json(setsPath, 'POST', { name: ' ', settings: {} })).status, 422);
    const draftResponse = await json(setsPath, 'POST', { name: ' New draft ' });
    assert.equal(draftResponse.status, 201);
    const draft = await draftResponse.json();
    const draftPath = setsPath + '/' + draft.id;
    assert.ok((await list()).sets.some(set => set.id === draft.id && set.name === 'New draft' && set.episodeCount === 0));
    const draftSnapshot = await fetch(root + draftPath).then(response => response.json());
    assert.deepEqual(draftSnapshot.set, { name: 'New draft', settings: { background: '', characters: [] }, references: [] });
    assert.equal((await json(draftPath + '/generate', 'POST', { count: 1, language: 'ko', key: randomUUID() })).status, 422);
    const rename = await json(draftPath, 'PATCH', { name: 'Draft renamed', revision: draft.revision });
    assert.equal(rename.status, 200);
    const renamedDraft = await rename.json();
    assert.equal((await json(draftPath, 'PATCH', { name: 'Stale draft', revision: draft.revision })).status, 409);
    const fillDraft = await json(draftPath, 'PUT', { ...localSet, name: 'Draft renamed', revision: renamedDraft.revision });
    assert.equal(fillDraft.status, 200);
    const filledDraft = await fetch(root + draftPath).then(response => response.json());
    assert.equal(filledDraft.set.settings.characters.length, localSet.settings.characters.length);
    assert.equal((await fetch(root + draftPath, { method: 'DELETE' })).status, 204);
    assert.equal((await list()).comicAiConfigured, false);
    assert.equal((await list()).sets.length, 2);
    const start = (set = setId, bookSummary = readerSummary) => json('/comic?' + query, 'POST', {
      mode: 'initial', revision: null, language: 'ko', setId: set, bookSummary, summaryOrigin: 'reader',
    });
    const blocked = await start();
    assert.equal(blocked.status, 503);
    assert.deepEqual(await blocked.json(), { code: 'comicai' });
    assert.equal(calls, 0);
    const refused = await json('/education/comicai', 'PUT', { url: 'https://user:pass@comicai.test' });
    assert.equal(refused.status, 400);
    const configured = await json('/education/comicai', 'PUT', { url: ' http://comicai.test/service/ ' });
    assert.deepEqual(await configured.json(), { url: 'http://comicai.test/service' });
    await education.ensureSchema();
    assert.equal(await education.comicAiUrl(), 'http://comicai.test/service');
    assert.equal((await list()).comicAiConfigured, true);
    assert.deepEqual(await outlineStatus(), { published: [], existing: [], comicAiConfigured: true, hasPreparedEpisodes: false });
    assert.equal((await start(otherSet)).status, 409);
    const generate = () => json(setPath + '/generate', 'POST', { count: 1, language: 'ko', key: randomUUID() });
    const noDefault = await generate();
    assert.equal(noDefault.status, 503);
    assert.deepEqual(await noDefault.json(), { code: 'educationLlm' });
    selectedText = firstText;
    const submitted = await generate();
    assert.equal(submitted.status, 202);
    const queued = await submitted.json();
    assert.deepEqual(queued, { id: queued.id, status: 'queued', requested: 1, progress: { phase: 'preparing' } });
    const sync = () => fetch(root + setPath + '/generation').then(response => response.json());
    const job = jobs.get(queued.id);
    const active = [{ index: 1, status: 'validating' }];
    job.episodeProgress = { phase: 'validating', requested: 1, completed: 0,
      active: [...active, { index: 2, status: 'generating' }] };
    const progress = { phase: 'validating', completed: 0, active };
    assert.deepEqual((await sync()).progress, progress);
    delete job.episodeProgress;
    job.status = 'failed';
    job.error = { code: 'script', message: 'Raw model diagnostics' };
    const failed = await sync();
    assert.deepEqual(failed, { ...queued, status: 'failed', progress, issue: { code: 'invalidDraft' } });
    assert.deepEqual((await fetch(root + setPath).then(response => response.json())).generation, failed);
    selectedText = laterText;
    const retried = await json(setPath + '/generation/retry', 'POST', { id: failed.id });
    assert.equal(retried.status, 202);
    const generationRetry = await retried.json();
    assert.notEqual(generationRetry.id, failed.id);
    assert.deepEqual(generationRetry.progress, { phase: 'preparing' });
    assert.equal(generationRetry.issue, undefined);
    assert.deepEqual(await sync(), { ...generationRetry, status: 'running', progress: { phase: 'saving', completed: 1 } });
    const [finished, concurrent, refreshed] = await Promise.all([sync(), sync(), list()]);
    const done = [finished, concurrent];
    assert.deepEqual(done.map(job => [job.status, job.count]), [['succeeded', 1], ['succeeded', 1]]);
    assert.deepEqual(refreshed.sets.map(row => row.episodeCount), [0, 1]);
    assert.deepEqual((await list()).sets.map(row => row.episodeCount), [0, 1]);
    assert.deepEqual(await outlineStatus(), { published: [], existing: [], comicAiConfigured: true, hasPreparedEpisodes: true });
    const savedSet = await (await fetch(root + setPath)).json();
    assert.equal(savedSet.episodes.length, 1);
    assert.deepEqual(savedSet.episodes[0].outline, outline);
    assert.equal(savedSet.set.references.length, 24);
    const episodePath = setPath + '/episodes/' + savedSet.episodes[0].id;
    const { outline: _outline, ...edited } = episode;
    assert.equal((await json(episodePath, 'PUT', edited)).status, 200);
    assert.deepEqual((await (await fetch(root + setPath)).json()).episodes[0].outline, outline);
    const nextGeneration = await generate();
    assert.equal(nextGeneration.status, 202);
    const nextJob = await nextGeneration.json();
    assert.deepEqual((await sync()).progress, { phase: 'generating' });
    jobs.get(nextJob.id).episodeProgress = { phase: 'validating', requested: 1, completed: 0, active,
      issue: { code: 'invalid_draft', index: 1 } };
    const cancelledGeneration = await json(setPath + '/generation/cancel', 'POST', { id: nextJob.id });
    assert.equal(cancelledGeneration.status, 200);
    const stopped = await cancelledGeneration.json();
    assert.deepEqual(stopped, { ...nextJob, status: 'cancelled', progress, issue: { code: 'invalidDraft', index: 1 } });
    assert.deepEqual((await fetch(root + setPath).then(response => response.json())).generation, stopped);
    assert.equal((await json(setsPath + '/' + otherSet + '/episodes', 'POST', { ...episode, characterIds: ['a', 'outside'] })).status, 422);
    assert.equal((await json(setPath, 'PUT', { ...localSet, revision: randomUUID() })).status, 409);
    assert.equal((await start(null)).status, 400);
    assert.equal((await start(setId, 'x'.repeat(24_001))).status, 400);
    const admitted = await start();
    assert.equal(admitted.status, 202);
    const first = await admitted.json();
    assert.equal(first.phase, 'script');
    assert.deepEqual(await outlineStatus(), { published: [], existing: [book.key], comicAiConfigured: true, hasPreparedEpisodes: true });
    assert.equal((await start()).status, 409);
    const cancelled = await fetch(root + '/comic/jobs/' + first.id, { method: 'DELETE' });
    assert.equal((await cancelled.json()).phase, 'cancelled');
    const resumed = await json('/comic?' + query, 'POST', { mode: 'resume', revision: null, language: 'ko' });
    assert.equal(resumed.status, 202);
    const second = await resumed.json();
    assert.notEqual(first.id, second.id);
    assert.deepEqual(retries, [{ id: first.id, body: { pdfitText: laterText } }]);
    const artifacts = { storyboard: story, art: { panels: [{ panel: 1 }, { panel: 2 }] }, assemble: { pages: assembledPages },
      episode_match: { episode, reason: 'The idea fits' } };
    jobs.set(second.id, { id: second.id, status: 'running', stage: 'assemble', artifacts, error: null });
    const progressRows = await (await fetch(root + '/comic/tasks?ids=' + second.id)).json();
    assert.equal(progressRows.some(task => task.stage === 'summary'), false);
    const pipeline = await (await fetch(root + '/comic/pipeline?' + query)).json();
    for (const stage of ['episode_match', 'layout', 'review', 'assemble']) {
      assert.ok(pipeline.tasks.some(task => task.stage === stage), 'missing stage ' + stage);
    }
    jobs.get(second.id).status = 'succeeded';
    const completed = await (await fetch(root + '/comic/saved?' + query)).json();
    assert.equal(completed.record.published.title, 'External result');
    assert.deepEqual(await outlineStatus(), { published: [book.key], existing: [book.key], comicAiConfigured: true, hasPreparedEpisodes: true });
    assert.deepEqual(completed.record.published.production, { setName: 'Test set', episodeTitle: episode.title });
    assert.deepEqual(completed.record.published.assembledPages, assembledPages);
    // Simulate a page saved before assembled images moved out of the comic row.
    await pool.query(`
      WITH moved AS (
        DELETE FROM study_comic_pages WHERE (folder, filename, section_key) = ($1, $2, $3) RETURNING page, png
      )
      UPDATE study_comics SET assembled_images = (SELECT array_agg(png ORDER BY page) FROM moved)
      WHERE (folder, filename, section_key) = ($1, $2, $3)`, [book.folder, book.filename, book.key]);
    const readPage = async (revision, page = 1) => fetch(root + '/comic/page/' + page + '?' + query + '&revision=' + revision);
    const oldRevision = completed.record.imageRevision;
    const firstPage = await readPage(oldRevision);
    assert.equal(firstPage.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await firstPage.arrayBuffer()), original);
    assert.equal((await readPage(oldRevision, 2)).status, 404);
    await fetch(root + '/comic/saved?' + query);
    assert.deepEqual(downloads, [second.id]);
    assert.ok((await store.comicAiLinks.byId(second.id)).imported);
    const scene = 'Only the second panel shows a falling cup.';
    const rework = (rev, scoped = query) => json('/comic/pipeline/rework?' + scoped, 'POST', {
      from: second.id, stage: 'image', page: 2, value: scene, revision: rev,
    });
    assert.equal((await rework(randomUUID())).status, 409);
    assert.equal((await rework(completed.record.revision, new URLSearchParams({ ...book, key: '1' }))).status, 409);
    selectedText = firstText;
    const retryResponse = await rework(completed.record.revision);
    assert.equal(retryResponse.status, 202);
    const retry = await retryResponse.json();
    assert.deepEqual(retries[1], { id: second.id, body: { pdfitText: firstText, from: 'art', panel: 2, previous: {
      storyboard: { ...story, panels: [story.panels[0], { ...story.panels[1], scene }] },
    } } });
    assert.deepEqual(Buffer.from(await (await readPage(oldRevision)).arrayBuffer()), original);
    jobs.set(retry.id, { id: retry.id, status: 'succeeded', stage: 'assemble', artifacts: { ...artifacts, assemble: { pages: [] } }, error: null });
    const incomplete = await (await fetch(root + '/comic/saved?' + query)).json();
    assert.equal(incomplete.record.imageRevision, oldRevision);
    assert.equal(incomplete.job.error, 'image');
    assert.equal((await store.comicAiLinks.byId(retry.id)).imported, false);
    jobs.get(retry.id).artifacts = artifacts;
    const next = await (await fetch(root + '/comic/saved?' + query)).json();
    assert.notEqual(next.record.imageRevision, oldRevision);
    assert.deepEqual(Buffer.from(await (await readPage(next.record.imageRevision)).arrayBuffer()), redrawn);
    assert.deepEqual(downloads, [second.id, retry.id]);

    const pageCount = 69;
    const cutCount = 2 * pageCount;
    const productionStory = { ...story, panels: Array.from({ length: cutCount }, (_, i) => ({ ...panel, scene: 'Scene ' + (i + 1) })) };
    const productionPages = Array.from({ length: pageCount }, (_, i) => ({
      page: i + 1, layoutId: 'two-panel', width: 96, height: 128, displayWidth: 48, displayHeight: 64,
      panelNumbers: [2 * i + 1, 2 * i + 2],
    }));
    const layout = { pages: productionPages.map(({ page, layoutId, panelNumbers }) => ({
      page, panelNumbers, layout: { id: layoutId, label: 'Two panels' }, panels: panelNumbers.map(() => ({ direction: 'Wide shot' })),
    })) };
    selectedText = laterText;
    const rewrite = await json('/comic?' + query, 'POST', {
      mode: 'rewrite', language: 'ko', revision: next.record.revision, setId, bookSummary: readerSummary,
    });
    assert.equal(rewrite.status, 202);
    const multi = await rewrite.json();
    const finalArtifacts = {
      storyboard: productionStory, layout, assemble: { pages: productionPages },
      art: { panels: productionStory.panels.map((_, i) => ({ panel: i + 1 })) },
    };
    jobs.set(multi.id, { id: multi.id, status: 'succeeded', stage: 'assemble', artifacts: finalArtifacts, error: null });
    const pngs = productionPages.map(({ page }) => page === pageCount ? redrawn : original);
    const wrongSize = await sharp({ create: { width: 48, height: 64, channels: 3, background: '#112233' } }).png().toBuffer();
    renderedPages.set(multi.id, [...pngs.slice(0, -1), wrongSize]);
    const invalidImage = await (await fetch(root + '/comic/saved?' + query)).json();
    assert.equal(invalidImage.job.error, 'image');
    assert.equal(invalidImage.record.imageRevision, next.record.imageRevision);
    assert.deepEqual(Buffer.from(await (await readPage(next.record.imageRevision)).arrayBuffer()), redrawn);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM study_comic_pages')).rows[0].count, 1);
    assert.equal((await store.comicAiLinks.byId(multi.id)).imported, false);

    renderedPages.set(multi.id, pngs);
    const lastPage = productionPages.at(-1);
    jobs.get(multi.id).artifacts = { ...finalArtifacts,
      assemble: { pages: [...productionPages.slice(0, -1), { ...lastPage, panelNumbers: [cutCount, cutCount - 1] }] } };
    const invalidOrder = await (await fetch(root + '/comic/saved?' + query)).json();
    assert.equal(invalidOrder.job.error, 'image');
    assert.equal(invalidOrder.record.imageRevision, next.record.imageRevision);

    jobs.get(multi.id).artifacts = finalArtifacts;
    const validPages = await (await fetch(root + '/comic/saved?' + query)).json();
    assert.equal(validPages.job.total, cutCount);
    assert.equal(validPages.job.done, cutCount);
    assert.equal(validPages.record.published.panels.length, cutCount);
    assert.deepEqual(validPages.record.published.assembledPages, productionPages);
    const savedPages = await pool.query('SELECT page FROM study_comic_pages ORDER BY page');
    assert.deepEqual(savedPages.rows.map(({ page }) => page), productionPages.map(({ page }) => page));
    assert.equal((await pool.query('SELECT assembled_images FROM study_comics')).rows[0].assembled_images, null);
    assert.deepEqual(Buffer.from(await (await readPage(validPages.record.imageRevision, pageCount)).arrayBuffer()), redrawn);
    assert.equal((await readPage(next.record.imageRevision)).status, 404);
    assert.equal((await readPage(validPages.record.imageRevision, pageCount + 1)).status, 404);
    assert.equal((await readPage(validPages.record.imageRevision, 2147483648)).status, 404);
    const multiPipeline = await (await fetch(root + '/comic/pipeline?' + query)).json();
    assert.deepEqual(multiPipeline.tasks.filter(task => task.stage === 'image').map(task => task.page),
      Array.from({ length: cutCount }, (_, i) => i + 1));
    assert.deepEqual(Buffer.from(await (await fetch(root + '/comic/tasks/' + multi.id + ':image:12/art')).arrayBuffer()), original);
    const retryLater = await json('/comic/pipeline/rework?' + query, 'POST', {
      from: multi.id, stage: 'image', page: 12, revision: validPages.record.revision,
    });
    assert.equal(retryLater.status, 202);
    assert.deepEqual(retries.at(-1), { id: multi.id, body: { from: 'art', panel: 12, pdfitText: laterText } });

    const failedCut = await retryLater.json();
    jobs.set(failedCut.id, { id: failedCut.id, status: 'failed', stage: 'review', artifacts: finalArtifacts, error: { code: 'image' } });
    const editCut = value => json('/comic/pipeline/rework?' + query, 'POST', {
      from: failedCut.id, stage: 'image', page: 12, revision: validPages.record.revision, value,
    });
    const previousCalls = retries.length;
    assert.equal((await editCut({ dialogue: [{ line: 1, text: 'Rejected speaker change.', speaker: 'c2' }] })).ok, false);
    assert.equal(retries.length, previousCalls);
    const panelEdit = { scene: 'Show two rows on the table.', lesson: '73 plus 21 totals 94.',
      dialogue: [{ line: 1, text: 'A total of 94.' }],
      scenario: { scene: 5, action: 'Two rows total 94.', dialogue: [{ line: 3, text: 'Count the rows.' }] },
      visuals: [{ item: 3, brief: 'Two rows with a sum of 94.' }],
      directions: [{ panel: 12, text: 'Keep both rows visible.' }] };
    const editedCutResponse = await editCut(panelEdit);
    assert.equal(editedCutResponse.status, 202);
    assert.deepEqual(retries.at(-1), { id: failedCut.id, body: { from: 'art', panel: 12, panelEdit, pdfitText: laterText } });
    const editedCut = await editedCutResponse.json();
    jobs.set(editedCut.id, { id: editedCut.id, status: 'failed', stage: 'review', artifacts: finalArtifacts, error: { code: 'image' } });
    const editTails = value => json('/comic/pipeline/rework?' + query, 'POST', {
      from: editedCut.id, stage: 'review', page: 0, revision: validPages.record.revision, value,
    });
    const tailEdit = { panel: 12, lines: [{ line: 1, speaker: 'c1', side: 'right' }] };
    const beforeTail = retries.length;
    assert.equal((await editTails({ ...tailEdit, lines: [{ line: 1, speaker: 'c2', side: 'right' }] })).ok, false);
    assert.equal(retries.length, beforeTail);
    const tailResponse = await editTails(tailEdit);
    assert.equal(tailResponse.status, 202);
    assert.deepEqual(retries.at(-1), { id: editedCut.id, body: { from: 'review', tailEdit, pdfitText: laterText } });
    assert.deepEqual(Buffer.from(await (await readPage(validPages.record.imageRevision, pageCount)).arrayBuffer()), redrawn);

    const unfinished = await tailResponse.json();
    jobs.set(unfinished.id, { id: unfinished.id, status: 'failed', stage: 'art',
      artifacts: { storyboard: productionStory, layout }, error: { code: 'image' } });
    const resumedArt = await json(`/comic/tasks/${unfinished.id}:image:12/retry`, 'POST');
    assert.equal(resumedArt.status, 202);
    assert.deepEqual(retries.at(-1), { id: unfinished.id, body: { from: 'art', pdfitText: laterText } });
    assert.deepEqual(Buffer.from(await (await readPage(validPages.record.imageRevision, pageCount)).arrayBuffer()), redrawn);

    const artRetry = await resumedArt.json();
    const reviewJob = { id: artRetry.id, status: 'failed', stage: 'review', artifacts: finalArtifacts,
      error: { code: 'image', message: 'image: panel 12 did not pass review with dialogue margins: The label covers the cup.' } };
    jobs.set(artRetry.id, reviewJob);
    const readReviewTask = async () => (await (await fetch(root + '/comic/pipeline?' + query)).json()).tasks
      .find(task => task.stage === 'review');
    const blockedReview = await readReviewTask();
    assert.equal(blockedReview.status, 'failed');
    assert.equal(blockedReview.reviewPanel, 12);
    assert.equal(blockedReview.artObservation, 'The label covers the cup.');
    for (const error of [
      { code: 'image', message: 'image: panel 9999 did not pass review: Out of range.' },
      { code: 'provider', message: 'provider: art review panel 12: request timed out' },
    ]) {
      jobs.set(artRetry.id, { ...reviewJob, error });
      const projected = await readReviewTask();
      assert.equal(projected.reviewPanel, undefined);
      assert.equal(projected.artObservation, undefined);
    }
    jobs.set(artRetry.id, reviewJob);
    const moveToMargins = value => json('/comic/pipeline/rework?' + query, 'POST', {
      from: artRetry.id, stage: 'review', page: 0, revision: validPages.record.revision, value,
    });
    const beforeMargins = retries.length;
    assert.equal((await moveToMargins({ marginPanel: cutCount + 1 })).ok, false);
    assert.equal((await moveToMargins({ marginPanel: 12, ...tailEdit })).ok, false);
    assert.equal(retries.length, beforeMargins);
    assert.equal((await moveToMargins({ marginPanel: 12 })).status, 202);
    assert.deepEqual(retries.at(-1), { id: artRetry.id, body: { from: 'review', marginPanel: 12, pdfitText: laterText } });
    assert.deepEqual(Buffer.from(await (await readPage(validPages.record.imageRevision, pageCount)).arrayBuffer()), redrawn);

    // A job created before production imports has no kind column in its INSERT.
    const legacyBook = { ...book, key: '2' };
    const legacySection = { ...section, key: legacyBook.key };
    await pool.query(`INSERT INTO study_comicai_jobs(id,folder,filename,section_key,section,url,language,source)
      VALUES($1,$2,$3,$4,$5,$6,'ko','source')`,
    [legacyJob, book.folder, book.filename, legacyBook.key, legacySection, await education.comicAiUrl()]);
    const rectangles = [{ x: 0.1, y: 0.1, width: 0.4, height: 0.2 }];
    jobs.set(legacyJob, { id: legacyJob, status: 'succeeded', stage: 'lettering', error: null,
      artifacts: { storyboard: { ...story, panels: [panel] }, lettering: { panels: [{ panel: 1, composed: true, balloons: rectangles }] } } });
    const classic = await (await fetch(root + '/comic/saved?' + new URLSearchParams(legacyBook))).json();
    assert.equal(classic.job.kind, 'episode');
    assert.deepEqual(classic.record.published.panels[0].balloons, rectangles);
    assert.deepEqual(await store.image(legacyBook, classic.record.imageRevision, 0), original);
    assert.equal(classic.record.published.assembledPages, undefined);
    await json('/education/comicai', 'PUT', { url: '' });
    const legacy = await (await fetch(root + '/comic/saved?' + query)).json();
    assert.equal(legacy.record.published.title, 'External result');
    assert.equal((await start()).status, 503);

    const manualBook = { ...book, key: '1' };
    await store.jobs.saveManual({ book: manualBook, section: { ...section, key: '1' }, revision: null, language: 'ko',
      version: 'saved-draft', source: 'manual', settings: null }, story, [null, null], false);
    const manual = await (await fetch(root + '/comic/saved?' + new URLSearchParams(manualBook))).json();
    assert.equal(manual.job.resumable, false);
    assert.equal(manual.progress, null);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await pool.end();
    await admin.query('DROP SCHEMA "' + schema + '" CASCADE');
    await admin.end();
  }
});
