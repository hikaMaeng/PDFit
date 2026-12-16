import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { EmbeddingStore } from '../dist/server/embedding/store.js';
import { EmbeddingService } from '../dist/server/embedding/service.js';
import { EmbeddingClient, EmbeddingUpstreamError } from '../dist/server/embedding/client.js';
import { AiModelQueue } from '../dist/server/services/aiModelQueue.js';
import { PostgresMetadataStore } from '../dist/server/postgres/index.js';
import { TaskScheduler } from '../dist/server/tasks/taskScheduler.js';

const database = process.env.PDFIT_TEST_DATABASE_URL;
const choice = { serverId: 1, modelId: 'rollover-fixture' };
const model = { name: 'rollover-fixture', dimensions: 4, indexDimensions: 2, embeddingConcurrency: 1,
  maxInputTokens: 512, matryoshka: true, revision: '', documentPrefix: '', queryPrefix: '' };

async function fixture(callback) {
  const schema = `embedding_rollover_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: database });
  const db = new pg.Pool({ connectionString: database, options: `-c search_path=${schema},public` });
  try {
    await admin.query(`CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE SCHEMA ${schema}`);
    await new PostgresMetadataStore(db, '.').ensureSchema();
    const store = new EmbeddingStore(db);
    await store.ensureSchema();
    await db.query(`INSERT INTO books(folder,filename,size,modified_at) VALUES ('fixture','source.pdf',42,'2026-11-28T00:00:00Z')`);
    await callback(db, store);
  } finally {
    await db.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
}

function insertComment(db, body) {
  return db.query(`INSERT INTO book_comments(id,folder,filename,body)
    VALUES (gen_random_uuid(),'fixture','source.pdf',$1) RETURNING id`, [body]).then(({ rows }) => rows[0].id);
}

async function until(check, description) {
  for (let tries = 0; tries < 500; tries++) {
    const result = await check();
    if (result) return result;
    await delay(20);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

test('default embedding concurrency indexes multiple HTTP batches while preserving the configured batch width', { skip: !database }, async () => {
  await fixture(async (db, store) => {
    const endpoint = { baseUrl: 'http://fixture.test/v1', headers: {}, model: { ...model, embeddingConcurrency: 2 },
      requestQueue: new AiModelQueue(2) };
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const inputs = [];
    const client = new EmbeddingClient(async (_url, { body }) => {
      const { input } = JSON.parse(body);
      inputs.push(input);
      await held;
      return Response.json({ data: input.map((_, index) => ({ index, embedding: [1, 2, 3, 4] })) });
    });
    const scheduler = new TaskScheduler({ intervalMs: 60_000, concurrency: 1 });
    const service = new EmbeddingService(store, async () => endpoint, client);
    service.register(scheduler);
    try {
      await store.transaction((connection) => store.activate(connection, choice, endpoint));
      for (let index = 1; index <= 4; index++) await insertComment(db, `Document ${index}`);
      service.wake();
      await until(() => inputs.length >= 2, 'two embedding requests before either finishes');
      assert.deepEqual(inputs, [['Document 1', 'Document 2'], ['Document 3', 'Document 4']]);
      release();
      await until(async () => (await db.query('SELECT id FROM embedding_chunks')).rowCount === 4, 'four persisted vectors');
    } finally {
      release();
      await until(async () => !(await service.status()).working, 'embedding service idle');
      await scheduler.stop();
    }
  });
});

test('ticks during an in-progress check only request one drain pass', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let checks = 0;
  const admission = [];
  const store = {
    active: async () => ({ choice, blocked: null, retryAt: null }),
    hasPending: async () => false,
    cleanup: async () => false,
    refill: async (_active, admitNew) => { admission.push(admitNew); return false; },
    reserve: async () => { if (++checks === 1) await held; return { jobs: [] }; },
    status: async () => ({}),
  };
  const scheduler = new TaskScheduler({ intervalMs: 60_000, concurrency: 1 });
  const service = new EmbeddingService(store, async () => ({ model }));
  service.register(scheduler);
  try {
    await scheduler.planNow();
    await until(() => checks === 1, 'first database check');
    await scheduler.planNow();
    await scheduler.planNow();
    assert.equal(checks, 1);
    release();
    await until(async () => checks === 2 && !(await service.status()).working, 'one follow-up check');
    assert.equal((await service.status()).rescanRequested, false);
    assert.equal((await service.status()).skippedPeriods, 2);
    assert.deepEqual(admission, [true, false]);
  } finally {
    release();
    await scheduler.stop();
  }
});

test('OCR representation changes keep revisions stable but a missing original stays partial', { skip: !database }, async () => {
  await fixture(async (db, store) => {
    await store.transaction(client => store.activate(client, choice, { baseUrl: 'http://fixture.test', headers: {}, model }));
    const active = await store.active();
    await db.query(`INSERT INTO book_page_ocr_search(folder,filename,page_index,source_size,source_modified_at,body,embedding_body)
      SELECT folder,filename,i,size,modified_at,'keyword',CASE WHEN i=0 THEN 'keyword' END FROM books CROSS JOIN generate_series(0,1) i`);
    const revisions = async () => (await db.query('SELECT revision FROM embedding_sources ORDER BY refid')).rows.map(r => r.revision);
    const before = await revisions();
    await db.query(`UPDATE book_page_ocr_search SET embedding_body=NULL,body_is_full=true WHERE page_index=0`);
    assert.deepEqual(await revisions(), before);
    await store.refill(active);
    const batch = await store.reserve(active, 2);
    assert.deepEqual(batch.jobs.map(job => [JSON.parse(job.refid)[2],job.text,job.partial]).sort(),
      [[0,'keyword',false],[1,'keyword',true]]);
    await store.release(active, batch);
    await db.query(`UPDATE book_page_ocr_search SET body_is_full=true WHERE page_index=1`);
    assert.notEqual((await revisions())[1], before[1]);
  });
});

test('library OCR search returns live pages from several books and excludes indexed annotations', { skip: !database }, async () => {
  await fixture(async (db, store) => {
    const endpoint = { baseUrl: 'http://127.0.0.1/v1', headers: {}, model };
    const client = new EmbeddingClient(async (_url, { body }) => Response.json({
      data: JSON.parse(body).input.map((_, index) => ({ index, embedding: [1, 2, 3, 4] })),
    }));
    const scheduler = new TaskScheduler({ intervalMs: 60_000, concurrency: 1 });
    const service = new EmbeddingService(store, async () => endpoint, client);
    service.register(scheduler);
    try {
      await store.transaction(connection => store.activate(connection, choice, endpoint));
      await db.query(`INSERT INTO books(folder,filename,size,modified_at) VALUES ('other','source.pdf',42,'2026-11-28T00:00:00Z')`);
      await db.query(`INSERT INTO book_page_ocr_search(folder,filename,page_index,source_size,source_modified_at,body,embedding_body)
        SELECT folder,filename,4,size,modified_at,'OCR in ' || folder,'OCR in ' || folder FROM books`);
      await insertComment(db, 'Reader annotation');
      service.wake();
      await until(async () => (await db.query('SELECT 1 FROM embedding_work WHERE ready')).rowCount === 3, 'three indexed sources');
      const { hits } = await service.searchLibraryOcr('a passage');
      assert.deepEqual(hits.map(({ scope, folder, filename, page, snippet }) => ({ scope, folder, filename, page, snippet })),
        ['fixture', 'other'].map(folder => ({ scope: 'page-ocr', folder, filename: 'source.pdf', page: 5, snippet: `OCR in ${folder}` })));
      await db.query(`UPDATE book_page_ocr_search SET body='New text', embedding_body='New text' WHERE folder='fixture'`);
      assert.deepEqual((await service.searchLibraryOcr('a passage')).hits.map(({ folder }) => folder), ['other']);
    } finally {
      await until(async () => !(await service.status()).working, 'embedding service idle');
      await scheduler.stop();
    }
  });
});

test('HNSW uses a single full vector for new equal dimensions, retaining older and truncated layouts', { skip: !database }, async () => {
  await fixture(async (db, store) => {
    const activate = (config) => store.transaction(client => store.activate(client, choice,
      { baseUrl: 'http://fixture.test', headers: {}, model: config }));
    const full = { ...model, name: 'full', indexDimensions: 4 };
    const legacy = { ...full, name: 'legacy' };
    await activate(legacy);
    // Recreate the shape of a profile restored from a pre-upgrade backup in this empty fixture.
    const old = (await store.active()).table;
    await db.query(`DROP INDEX "${old}_h"; ALTER TABLE "${old}" ADD COLUMN hnsw vector(4) NOT NULL;
      CREATE INDEX "${old}_h" ON "${old}" USING hnsw (hnsw vector_cosine_ops)`);
    const id = await insertComment(db, 'Searchable text');
    const vector = [1, 2, 3, 4];
    for (const config of [full, model, legacy]) {
      await activate(config);
      const active = await store.active();
      assert.equal(active.singleVector, config === full);
      assert.equal((await store.listTables())[0].indexDimensions, config.indexDimensions);
      await store.refill(active);
      const work = await store.reserve(active, 1);
      const [job] = work.jobs;
      assert.equal(job.refid, id);
      const chunk = { contents: job.text, start: 0, end: job.text.length, next: job.text.length, finished: true };
      await store.publish(active, work, [{ job, chunk, vector }], config.indexDimensions);
      const { rows: [row] } = await db.query(`SELECT * FROM "${active.table}"`);
      assert.equal(row.embedding, JSON.stringify(vector));
      assert.equal(row.hnsw, config === full ? undefined : JSON.stringify(vector.slice(0, config.indexDimensions)));
      assert.equal((await store.search(active, vector, config.indexDimensions, 1))[0].id, id);
    }
    await store.ensureSchema();
    await activate(full);
    const restored = await new EmbeddingStore(db).active();
    assert.equal(restored.singleVector, true);
    assert.equal((await store.searchBook(restored, vector, 1, { folder: 'fixture', filename: 'source.pdf' }))[0].id, id);
    await db.query(`DROP INDEX "${restored.table}_h"`);
    assert.equal((await store.listTables())[0].indexDimensions, null);
    await assert.rejects(activate(full), /index repair/);
    await db.query(`CREATE INDEX "${restored.table}_h" ON "${restored.table}" USING hnsw (embedding vector_cosine_ops)`);
    await activate(full);
    assert.equal((await store.search(await store.active(), vector, 4, 1))[0].id, id);
  });
});

test('pending revision markers survive other profiles clearing dirty and upgrade existing stale jobs', { skip: !database }, async () => {
  await fixture(async (db, store) => {
    const activate = (name) => store.transaction(client => store.activate(client, choice,
      { baseUrl: 'http://fixture.test', headers: {}, model: { ...model, name } }));
    await activate('first');
    await insertComment(db, 'initial');
    await store.refill(await store.active());
    await activate('second');
    await store.refill(await store.active());
    await db.query("UPDATE book_comments SET body = 'updated'");
    assert.equal((await db.query('SELECT 1 FROM embedding_work WHERE needs_refresh')).rowCount, 2);
    await store.refill(await store.active(), false);
    assert.equal((await db.query('SELECT 1 FROM embedding_sources WHERE dirty')).rowCount, 0);
    await activate('first');
    const first = await store.active();
    assert.equal(await store.refill(first, false), true);
    assert.equal(await store.refill(first, false), false);
    const work = await store.reserve(first, 1);
    assert.equal(work.jobs[0].text, 'updated');
    await db.query(`DROP TRIGGER pdfit_embedding_invalidate_pending ON embedding_sources;
      UPDATE book_comments SET body = 'before upgrade'`);
    await store.ensureSchema();
    assert.equal(await store.refill(first, false), true);
    assert.equal((await store.reserve(first, 1)).jobs[0].text, 'before upgrade');
    assert.equal((await db.query("SELECT to_regclass('embedding_work_source') IS NOT NULL AS indexed")).rows[0].indexed, true);
  });
});

test('a full queue refreshes existing slots and leaves new markers for an empty-queue period', { skip: !database }, async () => {
  await fixture(async (db, store) => {
    await store.transaction((client) => store.activate(client, choice, { baseUrl: 'http://127.0.0.1/v1', headers: {}, model }));
    const active = await store.active();
    await db.query(`INSERT INTO book_comments(id,folder,filename,body)
      SELECT gen_random_uuid(),'fixture','source.pdf','old' FROM generate_series(1,2000)`);
    await db.query('INSERT INTO embedding_work(profile,source,revision) SELECT $1,id,revision FROM embedding_sources', [active.profile]);
    const oldReservation = await store.reserve(active, 1);
    assert.equal(oldReservation.jobs[0].text, 'old');
    await db.query("UPDATE book_comments SET body = 'latest'");
    const newId = await insertComment(db, 'new while full');
    assert.equal((await store.renewCurrent(active, oldReservation)).size, 0);
    await store.release(active, oldReservation);
    await store.refill(active, false);
    assert.equal((await store.status(active)).pending, 2000);
    const next = await store.reserve(active, 1);
    assert.equal(next.jobs[0].text, 'latest');
    const { rows: [newSource] } = await db.query(`SELECT id, dirty FROM embedding_sources WHERE refid = $1`, [newId]);
    assert.equal(newSource.dirty, true);
    assert.equal((await db.query('SELECT 1 FROM embedding_work WHERE source = $1', [newSource.id])).rowCount, 0);
    await store.release(active, next);

    // Simulate acknowledgements freeing capacity. Discarding reservations and cursors in memory must not affect admission.
    await db.query('UPDATE embedding_work SET ready = true WHERE source IN (SELECT source FROM embedding_work ORDER BY source LIMIT 300)');
    const resumed = new EmbeddingStore(db);
    assert.equal(await resumed.hasPending(active), true);
    await resumed.refill(active, false);
    assert.equal((await db.query('SELECT 1 FROM embedding_work WHERE source = $1', [newSource.id])).rowCount, 0);
    await db.query('UPDATE embedding_work SET ready = true WHERE NOT ready');
    assert.equal(await resumed.hasPending(active), false);
  });
});

test('repeated edits of earlier IDs do not starve later change markers', { skip: !database }, async () => {
  await fixture(async (db, store) => {
    await store.transaction((client) => store.activate(client, choice, { baseUrl: 'http://127.0.0.1/v1', headers: {}, model }));
    const active = await store.active();
    await db.query(`UPDATE embedding_control SET scan_done = true; UPDATE embedding_discovery SET done = true;
      INSERT INTO book_comments(id,folder,filename,body)
      SELECT gen_random_uuid(),'fixture','source.pdf','initial' FROM generate_series(1,150)`);
    await store.refill(active);
    assert.equal((await store.status(active)).pending, 100);
    await db.query(`UPDATE embedding_work SET ready = true;
      UPDATE book_comments c SET body = 'edited again' FROM embedding_sources s WHERE s.id <= 100 AND c.id::text = s.refid`);
    await store.refill(active);
    const { rows: [later] } = await db.query('SELECT count(*)::int AS count FROM embedding_work WHERE source > 100');
    assert.equal(later.count, 50);
    const { rows: [earlier] } = await db.query('SELECT count(*)::int AS count FROM embedding_sources WHERE id <= 100 AND dirty');
    assert.equal(earlier.count, 100);
    await store.refill(active);
    assert.equal((await store.status(active)).pending, 150);
  });
});

test('overlapping periods skip admission until the next period that finds the queue empty', { skip: !database }, async () => {
  await fixture(async (db, store) => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const requests = [];
    let concurrent = 0;
    let peak = 0;
    const provider = createServer(async (req, res) => {
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      const buffers = [];
      for await (const part of req) buffers.push(part);
      const { input } = JSON.parse(Buffer.concat(buffers));
      requests.push(input);
      if (input.includes('old document')) await held;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [1, 2, 3, 4] })) }));
      concurrent -= 1;
    });
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    const endpoint = { baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, headers: {}, model };
    const scheduler = new TaskScheduler({ intervalMs: 60_000, concurrency: 1 });
    const service = new EmbeddingService(store, async () => endpoint);
    service.register(scheduler);
    try {
      await store.transaction((client) => store.activate(client, choice, endpoint));
      const oldId = await insertComment(db, 'old document');
      await scheduler.planNow();
      await until(() => requests.length === 1, 'first embedding HTTP request');
      await db.query('UPDATE book_comments SET body = $2 WHERE id = $1', [oldId, 'intermediate edit']);
      await db.query('UPDATE book_comments SET body = $2 WHERE id = $1', [oldId, 'final edit']);
      const newId = await insertComment(db, 'another document');
      for (let tick = 0; tick < 3; tick++) await scheduler.planNow();
      assert.deepEqual(requests, [['old document']]);
      assert.equal((await service.status()).rescanRequested, true);
      assert.equal((await service.status()).skippedPeriods, 3);
      release();
      const active = await store.active();
      await until(async () => !(await store.hasPending(active)) && !(await service.status()).working, 'old queue drained');
      assert.deepEqual(requests, [['old document'], ['final edit']]);
      const { rows: [pending] } = await db.query(`SELECT dirty, EXISTS (SELECT 1 FROM embedding_work w WHERE w.source = s.id) AS admitted
        FROM embedding_sources s WHERE s.refid = $1`, [newId]);
      assert.deepEqual(pending, { dirty: true, admitted: false });
      await scheduler.planNow();
      await until(async () => (await service.status()).state === 'ready', 'all latest revisions published');
      assert.equal(peak, 1);
      assert.deepEqual(requests.flat().sort(), ['another document', 'final edit', 'old document']);
      const { rows } = await db.query(`SELECT contents FROM "${active.table}" ORDER BY contents`);
      assert.deepEqual(rows.map((row) => row.contents), ['another document', 'final edit']);
      const hits = await store.search(active, [1, 2, 3, 4], 2, 10, 'book-comment');
      assert.deepEqual(hits.map((hit) => hit.snippet).sort(), ['another document', 'final edit']);
    } finally {
      release();
      await scheduler.stop();
      await until(async () => !(await service.status()).working, 'in-flight reservation released');
      provider.closeAllConnections();
      await new Promise((resolve) => provider.close(resolve));
    }
  });
});

test('a provider retry deadline survives a scheduler replacement and subsequent ticks', { skip: !database }, async () => {
  await fixture(async (db, store) => {
    const endpoint = { baseUrl: 'http://127.0.0.1/v1', headers: {}, model };
    let calls = 0;
    const client = { embed: async () => {
      if (++calls === 1) throw new EmbeddingUpstreamError(429, Date.now() + 120_000);
      return [[1, 2, 3, 4]];
    } };
    const firstScheduler = new TaskScheduler({ intervalMs: 60_000, concurrency: 1 });
    const secondScheduler = new TaskScheduler({ intervalMs: 60_000, concurrency: 1 });
    const firstService = new EmbeddingService(store, async () => endpoint, client);
    const secondService = new EmbeddingService(new EmbeddingStore(db), async () => endpoint, client);
    firstService.register(firstScheduler);
    secondService.register(secondScheduler);
    try {
      await store.transaction((connection) => store.activate(connection, choice, endpoint));
      await insertComment(db, 'first queued');
      await insertComment(db, 'second queued');
      await firstScheduler.planNow();
      await until(async () => {
        const status = await firstService.status();
        return status.retryAt && !status.working;
      }, 'provider retry deadline saved');
      await firstScheduler.stop();
      const newId = await insertComment(db, 'Arrived during cooldown');
      for (let tick = 0; tick < 3; tick++) {
        await secondScheduler.planNow();
        await until(async () => !(await secondService.status()).working, 'paused scheduler check');
      }
      assert.equal(calls, 1);
      assert.equal((await secondService.status()).pending, 2);
      assert.equal((await secondService.status()).skippedPeriods, 3);
      // The resume tick compares timestamps with both the Node and database clocks.
      const eligibleAt = new Date(0);
      await db.query('UPDATE embedding_control SET retry_not_before = $1', [eligibleAt]);
      await db.query('UPDATE embedding_work SET due = $1', [eligibleAt]);
      await secondScheduler.planNow();
      const active = await store.active();
      await until(async () => !(await store.hasPending(active)) && !(await secondService.status()).working, 'retry and remaining work completed');
      assert.equal(calls, 3);
      assert.equal((await secondService.status()).skippedPeriods, 4);
      assert.equal((await db.query('SELECT dirty FROM embedding_sources WHERE refid = $1', [newId])).rows[0].dirty, true);
      await secondScheduler.planNow();
      await until(async () => (await secondService.status()).state === 'ready', 'remaining changes admitted');
      assert.equal(calls, 4);
    } finally {
      await firstScheduler.stop();
      await secondScheduler.stop();
    }
  });
});

test('embedding tables show physical dimensions for current and previous profiles', { skip: !database }, async () => {
  await fixture(async (db, store) => {
    assert.deepEqual(await store.listTables(), []);
    for (const config of [model, { ...model, name: 'second', dimensions: 6, indexDimensions: 3 }]) {
      await store.transaction(client => store.activate(client, choice, { baseUrl: 'http://example.test', headers: {}, model: config }));
    }
    const rows = await store.listTables();
    assert.deepEqual(rows.map(({ table, ...row }) => row), [
      { model: 'second', dimensions: 6, indexDimensions: 3, active: true },
      { model: model.name, dimensions: 4, indexDimensions: 2, active: false },
    ]);
    assert.match(rows[0].table, /^emb_second_[a-f0-9]{24}$/);
    await db.query('DROP INDEX "' + rows[0].table + '_h"');
    assert.equal((await store.listTables())[0].indexDimensions, null);
  });
});
