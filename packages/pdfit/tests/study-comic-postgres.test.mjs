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
    assert.equal(record.draft.title, 'Edited');
    assert.equal(record.published.title, 'Original');
    assert.equal(record.publishedSource, 'source');
    assert.deepEqual(await comic.image(book, revision, 0), pngBytes);
    assert.equal(await comic.remove(book, publishedRev), false);
    assert.equal(await comic.remove(book, revision), true);
    assert.equal(await comic.get(book), null);
    assert.deepEqual(await comic.publishedSections(book), []);

    const section = { key: book.key, title: 'Recovery', first: 1, last: 1 };
    const job = await comic.jobs.enqueue({ book, section, version: 'v1', source: 'source', revision: null, language: 'ko', settings: null });
    assert.equal(await comic.jobs.run('script', async () => {}), 'worked');
    assert.equal((await comic.jobs.latest(book)).running, true);
    const resumed = createStudyComicStore(pool);
    const draft = { ...story, panels: [{}] };
    assert.equal(await resumed.jobs.run('script', (claimed, client) => resumed.jobs.finishScript(client, claimed, draft)), 'worked');
    assert.equal((await resumed.jobs.latest(book)).phase, 'images');
    assert.equal(await resumed.jobs.run('images', async () => {}), 'worked');
    assert.equal(await comic.jobs.run('images', async () => assert.fail('An unconfirmed image request must not be repeated')), 'idle');
    assert.equal((await comic.jobs.list([job.id]))[0].phase, 'failed');
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});

it('queues separate sections, runs text and image work concurrently, and prevents a cancelled job from publishing', { skip: !database }, async () => {
  const schema = `study_comic_queue_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: database });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new Pool({ connectionString: database, options: `-c search_path=${schema},public` });
  let server;
  try {
    await pool.query('CREATE TABLE books (folder TEXT NOT NULL, filename TEXT NOT NULL, PRIMARY KEY (folder, filename))');
    await pool.query('INSERT INTO books VALUES ($1, $2)', ['test', 'queue.pdf']);
    const store = createStudyComicStore(pool);
    await store.ensureSchema();
    const sections = ['First image task', 'Second script task', 'Queued to cancel'].map((title, index) => ({
      key: String(index), title, first: index + 1, last: index + 1,
    }));
    const character = { id: 'ref', name: 'Asuna', persona: 'A guide', appearance: 'Red coat', importance: 1, photos: [] };
    let snapshots = 0;
    const source = {
      section: async ({ key }) => sections[Number(key)],
      snapshot: async ({ key }) => {
        snapshots++;
        const section = sections[Number(key)];
        return { section, pages: [{ page: section.first, text: 'A source sentence.' }], version: 'v1', hash: `source-${key}` };
      },
      commit: async (_book, _snapshot, action) => action(),
    };
    function deferred() {
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      return { promise, resolve };
    }
    const firstImage = deferred();
    const imageAborted = deferred();
    const secondScript = deferred();
    const releaseSecond = deferred();
    const scripts = [];
    const images = [];
    const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#6789ab' } }).png().toBuffer();
    const request = async (url, init) => {
      const payload = JSON.parse(init.body);
      if (String(url).endsWith('/chat/completions')) {
        const context = JSON.parse(payload.messages[1].content);
        scripts.push(context.section);
        if (context.section === sections[1].title) {
          secondScript.resolve();
          await releaseSecond.promise;
        }
        const panel = { scene: context.section, lesson: 'A source sentence.', page: context.pages[0].page, cast: ['c1'],
          dialogue: [{ speaker: 'c1', text: 'A line.' }] };
        const storyboard = { title: context.section, panels: [panel, panel, panel] };
        return Response.json({ choices: [{ message: { content: JSON.stringify(storyboard) }, finish_reason: 'stop' }] });
      }
      images.push(payload.prompt);
      if (payload.prompt.includes(sections[0].title)) {
        firstImage.resolve();
        await new Promise((_, reject) => {
          const timer = setTimeout(() => reject(new Error('The image was not cancelled')), 12_000);
          const abort = () => { clearTimeout(timer); imageAborted.resolve(); reject(init.signal.reason); };
          if (init.signal.aborted) abort();
          else init.signal.addEventListener('abort', abort, { once: true });
        });
      }
      return Response.json({ data: [{ b64_json: png.toString('base64') }] });
    };

    const app = express();
    app.use(express.json());
    app.use('/comic', createStudyComicRouter({
      store, education: { get: async () => ({ background: '', characters: [character] }) },
      resolveScriptModel: async () => ({ baseUrl: 'http://example.test/v1', model: 'text' }),
      resolveImageModel: async () => ({ baseUrl: 'http://example.test/v1', model: 'image' }), request,
    }, source));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/comic`;
    const query = (key) => `folder=test&filename=queue.pdf&key=${key}`;
    const requestJob = (key, mode = 'initial', revision = null, storyboard) => fetch(`${url}?${query(key)}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode, revision, storyboard, language: 'ko' }) });
    const jobList = async (...jobs) => {
      const result = await fetch(`${url}/jobs?ids=${jobs.map(({ id }) => id).join(',')}`);
      assert.equal(result.status, 200);
      return result.json();
    };
    async function waitFor(promise) {
      let timer;
      try {
        return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Queue stage did not run')), 8000); })]);
      } finally { clearTimeout(timer); }
    }
    async function completed(job) {
      for (let tryNumber = 0; tryNumber < 200; tryNumber++) {
        const [row] = await jobList(job);
        if (row.phase === 'done') return row;
        assert.notEqual(row.phase, 'failed');
        await delay(25);
      }
      assert.fail('The accepted job was not published');
    }
    try {
      const a = await requestJob(0);
      assert.equal(a.status, 202);
      const first = await a.json();
      await waitFor(firstImage.promise);
      const b = await requestJob(1);
      assert.equal(b.status, 202);
      const second = await b.json();
      await waitFor(secondScript.promise);
      const c = await requestJob(2);
      assert.equal(c.status, 202);
      const third = await c.json();
      assert.equal((await requestJob(1)).status, 409);
      const states = await jobList(first, second, third);
      assert.deepEqual([first, second, third].map(({ id }) => {
        const job = states.find((state) => state.id === id);
        return [job.phase, job.running];
      }), [['images', true], ['script', true], ['script', false]]);
      assert.equal((await (await fetch(`${url}/jobs/${third.id}`, { method: 'DELETE' })).json()).phase, 'cancelled');
      assert.equal((await (await fetch(`${url}/jobs/${first.id}`, { method: 'DELETE' })).json()).phase, 'cancelled');
      await waitFor(imageAborted.promise);
      releaseSecond.resolve();
      assert.equal((await completed(second)).done, 3);
      assert.deepEqual(scripts, sections.slice(0, 2).map(({ title }) => title));
      assert.equal(images.length, 4);
      assert.deepEqual(await store.publishedSections({ folder: 'test', filename: 'queue.pdf' }), ['1']);
      const beforeRead = snapshots;
      const saved = await (await fetch(`${url}/saved?${query(1)}`)).json();
      assert.equal(saved.record.published.title, sections[1].title);
      assert.equal(snapshots, beforeRead);
      const rendered = await requestJob(1, 'render', saved.record.revision, { title: 'Edited', panels: saved.record.draft.panels });
      assert.equal(rendered.status, 202);
      const renderedJob = await rendered.json();
      assert.equal(renderedJob.scriptSkipped, true);
      assert.equal((await completed(renderedJob)).done, 3);
      assert.equal(scripts.length, 2);
      assert.equal((await store.get({ folder: 'test', filename: 'queue.pdf', key: '1' })).published.title, 'Edited');
    } finally { releaseSecond.resolve(); }
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
