import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { schemaPool } from './fixtures/schemaPool.mjs';
import { PostgresMetadataStore } from '../dist/server/postgres/index.js';
import { createOcrService } from '../dist/server/ocr/ocrService.js';
import { createOcrScan, coordinateScans } from '../dist/server/ocr/ocrScan.js';
import { createRegistrationScans } from '../dist/server/ocr/registrationScans.js';
import { createPostgresPageTranslation } from '../dist/server/postgres/pageTranslation.js';
import { createPageTranslationService } from '../dist/server/page-translation/service.js';
import { createPageSpeechAudioCache } from '../dist/server/page-speech/audioCache.js';

const skip = !process.env.PDFIT_TEST_DATABASE_URL;
const book = { folder: 'fixture', filename: 'race.pdf' };
const args = [book.folder, book.filename];
async function fixture(t) {
  const pool = await schemaPool(t);
  const a = new PostgresMetadataStore(pool, '.'), b = new PostgresMetadataStore(pool, '.');
  await a.ensureSchema();
  await a.syncBooks([{ ...book, size: 100, modified_at: '2026-12-23T00:00:00.000Z' }]);
  const { stamp } = await a.readerCatalog.book(book);
  return { pool, a, b, stamp };
}

// Pause after validation, before the transaction. Do not rely on scheduler timing.
function pause(store, method) {
  const arrived = Promise.withResolvers(), proceed = Promise.withResolvers();
  const original = store[method].bind(store);
  store[method] = async (...params) => {
    arrived.resolve();
    await proceed.promise;
    return original(...params);
  };
  return { arrived: arrived.promise, release: () => { store[method] = original; proceed.resolve(); } };
}

test('a stale OCR edit or translation cannot replace a committed page', { skip, timeout: 12000 }, async t => {
  const { pool, a, b, stamp } = await fixture(t);
  const [oa, ob] = [a,b].map(store => createOcrService({ catalog: store.readerCatalog, catalogPath: () => 'unused' }));
  await a.readerCatalog.write(book, stamp, 0, { text: 'base', source: 'text-layer', pageIndex: 0, pageCount: 1 });
  const base = await oa.getCachedPage(...args, 0);
  const gate = pause(a.readerCatalog, 'write');
  const late = oa.savePageText(...args, 0, base.revision, 'A');
  await gate.arrived;
  const saved = await ob.savePageText(...args, 0, base.revision, 'B');
  gate.release();
  await assert.rejects(late, { status: 409 });
  assert.equal((await ob.getCachedPage(...args, 0)).text, 'B');
  assert.equal(await a.readPageOcrText(...args, stamp, 0), 'B');

  const page = { ...book, page: 1 };
  const ta = createPostgresPageTranslation(pool), tb = createPostgresPageTranslation(pool);
  const sa = createPageTranslationService(ta, oa, {}), sb = createPageTranslationService(tb, ob, {});
  const result = markdown => ({ languages: { source: 'en', target: 'ko' }, input: { mode: 'manual', text: 'base' }, markdown });
  const g = pause(ta, 'save');
  const first = sa.save(page, result('A'), { previous: null });
  await g.arrived;
  assert.equal(await sb.save(page, result('B'), { previous: null }), true);
  g.release();
  assert.equal(await first, false);
  assert.equal((await tb.get(page)).translation.markdown, 'B');
  assert.equal(await ta.save(page, result('C'), result('B'), saved.revision), true);
  await oa.savePageText(...args, 0, saved.revision, 'edited');
  assert.equal(await tb.save(page, result('D'), result('C'), saved.revision), false);
  assert.equal(await tb.save(page, result('E'), result('B')), false);
});

test('a bookmark OCR attempt can only settle once and a retry keeps previous text', { skip }, async t => {
  const { pool, a, b } = await fixture(t);
  const id = randomUUID();
  await pool.query(`INSERT INTO bookmarks(id,folder,filename,page_index,x,y,width,height,border_color,image_mime_type,image_path)
    VALUES($1,$2,$3,0,0,0,1,1,'#ffffff','image/jpeg',$4)`,[id,...args,id+'/capture.jpg']);
  const { imageUrl } = await a.getBookmark(id);
  const done = { status: 'done', source: 'vision', text: 'saved' };
  const failure = { status: 'failed', error: 'timeout' };
  await a.setBookmarkOcr(id, { status: 'pending' }, imageUrl);
  const token = (await b.getBookmark(id)).ocr.updatedAt;
  assert.equal(await a.setBookmarkOcr(id, done, imageUrl, token), true);
  assert.equal(await b.setBookmarkOcr(id, failure, imageUrl, token), false);
  await b.setBookmarkOcr(id, { status: 'pending' }, imageUrl);
  assert.equal(await a.setBookmarkOcr(id, failure, imageUrl, token), false);
  const pending = (await a.getBookmark(id)).ocr;
  assert.notEqual(pending.updatedAt, token);
  assert.equal(await b.setBookmarkOcr(id, failure, imageUrl, pending.updatedAt), true);
  assert.equal((await a.getBookmark(id)).ocr.text, 'saved');
});

test('registration preserves an unattempted page on preparation failure', { skip, timeout: 8000 }, async t => {
  const { pool, a } = await fixture(t);
  const local = createOcrScan({ log() {}, resolveDocument: async () => { throw Error('temporary'); } });
  const scan = coordinateScans(local, a.readerCatalog.scans, () => {});
  const queue = createRegistrationScans(a.registrationScans, scan, () => {});
  queue.wake();
  while (queue.active()) await wait(20);
  const { rows } = await pool.query('SELECT next_page,last_failure,retry_after IS NOT NULL AS deferred FROM book_registration_scans');
  assert.deepEqual(rows, [{ next_page: 1, last_failure: 'error', deferred: true }]);
  assert.equal((await scan.get(...args)).status, 'failed');
  queue.stop();
  scan.stop();
});

test('a peer observes and cancels one shared OCR run and old writers lose authority', { skip, timeout: 10000 }, async t => {
  const { pool, a, b, stamp } = await fixture(t);
  const ready = Promise.withResolvers();
  const make = store => coordinateScans(createOcrScan({
    log() {}, resolveDocument: async () => ({ stamp }), prepare: () => ready.promise,
    concurrency: async () => 1, listIndexedPages: async () => [], recognizePage: async () => {},
  }), store.readerCatalog.scans, () => {});
  const first = make(a), second = make(b);
  const job = await first.start(...args, 1);
  assert.equal((await second.get(...args)).id, job.id);
  assert.equal((await second.start(...args, 1)).id, job.id);
  const { rows: [run] } = await pool.query('SELECT token FROM reader_ocr_runs');
  const queued = await a.registrationScans.next();
  assert.equal(await a.registrationScans.claim(queued, 1, randomUUID()), false);
  assert.equal((await second.cancel(...args, job.id)).status, 'cancelling');
  assert.equal(await a.registrationScans.claim(queued, 1, run.token), false);
  assert.equal((await b.registrationScans.next()).nextPage, 1);
  await assert.rejects(a.readerCatalog.write({ ...book, scanToken: run.token }, stamp, 0, null), { status: 409 });
  ready.resolve(1);
  while ((await first.get(...args)).status === 'cancelling') await wait(20);
  assert.equal((await first.get(...args)).status, 'cancelled');
  const next = await b.readerCatalog.scans.acquire(...args, 1);
  assert.ok(next.token);
  assert.equal(await b.registrationScans.claim(queued, 1, next.token), true);
  assert.equal(await a.readerCatalog.scans.publish(...args, run.token, job, true), null);
  await pool.query("UPDATE reader_ocr_runs SET expires_at=clock_timestamp()-interval '1 second'");
  assert.equal((await second.get(...args)).status, 'failed');
  assert.equal(await b.readerCatalog.scans.publish(...args, next.token, next.job, false), null);
  first.stop(); second.stop();
});

test('a second scheduler cannot execute a claimed or settled file operation', { skip, timeout: 8000 }, async t => {
  const { a, b } = await fixture(t);
  const store = a.libraryFileOperations;
  const { operation } = await store.enqueue(book, null);
  const release = await store.claim(operation.id);
  assert.ok(release);
  try { assert.equal(await b.libraryFileOperations.claim(operation.id), null); }
  finally { await release(); }
  const takeover = await b.libraryFileOperations.claim(operation.id);
  try { await store.finish(operation, { status: 'applied' }); }
  finally { await takeover(); }
  assert.equal(await store.claim(operation.id), null);
});

test('a speech cache miss clears presence only at that storage location', { skip }, async t => {
  const { a, b } = await fixture(t);
  const one = createPageSpeechAudioCache('site-a', a.readerCatalog);
  const two = createPageSpeechAudioCache('site-b', b.readerCatalog);
  const id = randomUUID(), profile = randomUUID();
  await a.readerCatalog.audio(id, one.storageProfile(profile), true);
  assert.deepEqual(await two.ready([id], profile), []);
  assert.equal(await two.read(id, profile), null);
  assert.deepEqual(await one.ready([id], profile), [id]);
});
