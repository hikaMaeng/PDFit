import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { parseBookstoreLinkChanges } from '../dist/common/protocol/bookstore-links/index.js';
import { findBookstoreLink } from '../dist/server/bookstore-links/lookup.worker.js';
import { createBookstoreLinksService } from '../dist/server/bookstore-links/service.js';
import { PostgresMetadataStore } from '../dist/server/postgres/index.js';
import { TaskScheduler } from '../dist/server/tasks/taskScheduler.js';

const yes24 = (id, title) => `<a class="gd_name" href="/product/goods/${id}">${title}</a>`;
const kyobo = (id, title) => `<a href="https://product.kyobobook.co.kr/detail/S${id}" class="prod_info">
  <span class="prod_category">[국내도서]</span><span id="cmdtName_S${id}">${title}</span></a>`;
const reply = (html, status = 200) => async () => new Response(html, { status });

test('bookstore lookup accepts matching titles and ignores related titles', async () => {
  assert.equal(await findBookstoreLink('yes24', 'AI 엔지니어링', reply(yes24(1, 'AI 에이전트 엔지니어링') + yes24(2, '<b>AI</b> 엔지니어링'))),
    'https://www.yes24.com/product/goods/2');
  assert.equal(await findBookstoreLink('kyobo', 'LLM 입문', reply(kyobo(1, 'LLM 입문 2권') + kyobo(2, '<em>LLM</em> 입문'))),
    'https://product.kyobobook.co.kr/detail/S2');
  assert.equal(await findBookstoreLink('yes24', 'LLM 입문', reply(yes24(3, 'LLM 실전'))), null);
});

test('a valid empty search and an unreadable or failed response are distinct', async () => {
  assert.equal(await findBookstoreLink('yes24', 'LLM 입문', reply('대한 검색결과가 없습니다.')), null);
  assert.equal(await findBookstoreLink('kyobo', 'LLM 입문', reply('<span id="search_result_count_text">상품 검색 결과가 없습니다.</span>')), null);
  await assert.rejects(findBookstoreLink('yes24', 'LLM 입문', reply('<html>Unreadable search</html>')), /could not be read/);
  await assert.rejects(findBookstoreLink('kyobo', 'LLM 입문', reply('', 429)), /HTTP 429/);
});

test('manual edits accept only matching storefront product links and allow removal', () => {
  assert.deepEqual(parseBookstoreLinkChanges({
    yes24: 'https://m.yes24.com/Goods/Detail/155209768?ref=sample',
    kyobo: null,
  }), { yes24: 'https://www.yes24.com/product/goods/155209768', kyobo: null });
  assert.equal(parseBookstoreLinkChanges({ yes24: 'https://product.kyobobook.co.kr/detail/S123' }), undefined);
  assert.equal(parseBookstoreLinkChanges({ kyobo: 'https://product.kyobobook.co.kr.example.com/detail/S123' }), undefined);
  assert.equal(parseBookstoreLinkChanges({ yes24: 'javascript:alert(1)' }), undefined);
});

test('queue wakes without a periodic plan, refills beyond one batch and caps parallel work', { timeout: 5_000 }, async () => {
  const size = 2;
  const pending = new Set(Array.from({ length: 35 }, (_, index) => `book-${index}.pdf`));
  const calls = [];
  let active = 0;
  let peak = 0;
  const scheduler = new TaskScheduler({
    intervalMs: 3_600_000, concurrency: size, runner: {
      size,
      get idleSlots() { return size - active; },
      async run(task) {
        calls.push(task.key);
        peak = Math.max(peak, ++active);
        await delay(1);
        active -= 1;
        return { ok: true, result: { yes24: null, kyobo: null }, durationMs: 1 };
      },
    },
  });
  const links = createBookstoreLinksService({
    ready: async (limit) => [...pending].slice(0, limit),
    prepare: async (filename) => pending.has(filename) ? {} : null,
    settle: async (filename) => { pending.delete(filename); },
  }, scheduler);
  links.wake();
  links.wake();
  while (pending.size > 0) await delay(5);
  await scheduler.whenIdle();
  assert.equal(scheduler.status().planCount, 0);
  assert.equal(peak, 2);
  assert.equal(calls.length, 35);
  assert.equal(new Set(calls).size, 35);
});

const databaseUrl = process.env.PDFIT_TEST_DATABASE_URL;
test('first registration and first hover queue once, and PostgreSQL retains each storefront outcome', { skip: !databaseUrl }, async () => {
  const client = new pg.Client({ connectionString: databaseUrl });
  const schema = `bookstore_links_${randomUUID().replaceAll('-', '')}`;
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}, public`);
    await client.query(`
      CREATE TABLE books (folder TEXT NOT NULL, filename TEXT NOT NULL, size BIGINT NOT NULL DEFAULT 0,
        modified_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (folder, filename));
      INSERT INTO books (folder, filename, size) VALUES ('Root', 'existing.pdf', 1);
    `);
    const db = {
      query: (...args) => client.query(...args),
      connect: async () => ({ query: (...args) => client.query(...args), release() {} }),
    };
    const metadata = new PostgresMetadataStore(db, '.');
    await metadata.ensureSchema();
    const { bookstoreLinks: store } = metadata;
    const existing = { folder: 'Root', filename: 'existing.pdf' };
    const registered = { folder: 'Other', filename: 'new.pdf' };
    const bookRecord = { ...registered, size: 1, modified_at: '2026-12-07T00:00:00Z' };
    assert.deepEqual(await store.read(existing, false), { matches: {}, polling: false, cleared: [] });
    await metadata.syncBooks([bookRecord]);
    assert.deepEqual(await store.ready(32), ['new.pdf']);
    assert.deepEqual(await store.read(existing, true), { matches: {}, polling: true, cleared: [] });
    await Promise.all([store.read(existing, true), store.read(existing, true)]);
    assert.deepEqual(await store.ready(32), ['new.pdf', 'existing.pdf']);

    await store.settle('new.pdf', { yes24: null });
    assert.deepEqual(await store.read(registered, true), { matches: { yes24: null }, polling: false, cleared: [] });
    await client.query("UPDATE bookstore_links SET ready_at = now() WHERE filename = 'new.pdf'");
    assert.deepEqual(await store.prepare('new.pdf'), { yes24: null });
    const kyoboUrl = 'https://product.kyobobook.co.kr/detail/S123';
    await store.settle('new.pdf', { kyobo: kyoboUrl });
    await metadata.syncBooks([{ ...bookRecord, size: 2 }]);
    await metadata.ensureSchema();
    assert.deepEqual(await store.read(registered, true), { matches: { yes24: null, kyobo: kyoboUrl }, polling: false, cleared: [] });
    assert.deepEqual(await store.ready(32), ['existing.pdf']);
    assert.equal(await store.read({ folder: 'Root', filename: 'unknown.pdf' }, true), null);

    const manual = 'https://www.yes24.com/product/goods/123';
    await metadata.syncBooks([{ ...bookRecord, folder: 'Copy' }]);
    await store.update(registered, { yes24: manual });
    await store.update(registered, { kyobo: null });
    await store.settle('new.pdf', { yes24: 'https://www.yes24.com/product/goods/456', kyobo: kyoboUrl });
    assert.deepEqual(await store.read(registered, false), { matches: { yes24: manual, kyobo: null }, polling: false, cleared: ['kyobo'] });
    assert.deepEqual(await store.read({ ...registered, folder: 'Copy' }, false), {
      matches: { yes24: 'https://www.yes24.com/product/goods/456', kyobo: kyoboUrl }, polling: false, cleared: [],
    });
    await metadata.relocateBook('Other', 'new.pdf', 'Archive', { name: 'renamed.pdf', size: 1, modifiedAt: bookRecord.modified_at });
    const moved = { folder: 'Archive', filename: 'renamed.pdf' };
    assert.deepEqual((await store.read(moved, false)).matches, { yes24: manual, kyobo: null });
    await metadata.purgeFile(moved.folder, moved.filename);
    await metadata.syncBooks([{ ...bookRecord, ...moved }]);
    assert.deepEqual((await store.read(moved, false)).matches, {});
  } finally {
    try { await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
    finally { await client.end(); }
  }
});
