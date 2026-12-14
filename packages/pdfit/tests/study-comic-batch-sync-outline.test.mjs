import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { syncBatchOutline } from '../dist/server/study-comic/batchOutline.js';

const key = { folder: 'AI', filename: 'study.pdf' };
const entries = [
  { key: '0', title: '교정한 첫 장', depth: 0, page: 8 },
  { key: '0.0', title: '같은 쪽의 첫 절', depth: 1, page: 8 },
  { key: '1', title: '교정한 둘째 장', depth: 0, page: 11 },
];

test('PostgreSQL replans an untouched book without an OCR index for blank pages',
  {skip: !process.env.PDFIT_TEST_DATABASE_URL}, async () => {
  const pool = new pg.Pool({connectionString:process.env.PDFIT_TEST_DATABASE_URL,max:1});
  const book = {...key, stage:'comic', done:12, total:12, startedAt:1, sections:[{key:'0',state:'pending'}]};
  const active = {...key, filename:'other.pdf', stage:'comic', sections:[{key:'1',state:'waiting',jobId:'active'}]};
  try {
    await pool.query(`
      CREATE TEMP TABLE study_comic_batch(singleton boolean,body jsonb);
      CREATE TEMP TABLE books(folder text,filename text,size bigint,modified_at text,available boolean);
      CREATE TEMP TABLE book_outlines(folder text,filename text,source_size bigint,source_modified_at text,
        updated_at timestamptz,entries jsonb,is_manually_edited boolean);
      CREATE TEMP TABLE study_comics(folder text,filename text);
      CREATE TEMP TABLE study_comic_jobs(folder text,filename text);
      CREATE TEMP TABLE study_comicai_jobs(folder text,filename text);
      INSERT INTO books VALUES ('AI','study.pdf',100,'v1',true);`);
    await pool.query("INSERT INTO book_outlines VALUES ('AI','study.pdf',100,'v1',now(),$1,true)",[JSON.stringify(entries)]);
    await pool.query('INSERT INTO study_comic_batch VALUES(true,$1)',[{id:'job',status:'running',books:[book,active]}]);
    const preview=await syncBatchOutline(pool,'job',1);
    await assert.rejects(syncBatchOutline(pool,'job',1,preview.hash));
    await pool.query(`UPDATE study_comic_batch SET body=jsonb_set(body,'{status}','"paused"')`);
    await pool.query("INSERT INTO study_comicai_jobs VALUES ('AI','study.pdf')");
    await assert.rejects(syncBatchOutline(pool,'job',1,preview.hash));
    await pool.query('DELETE FROM pg_temp.study_comicai_jobs');
    await syncBatchOutline(pool,'job',1,preview.hash);
    const result=(await pool.query('SELECT body FROM study_comic_batch')).rows[0].body;
    assert.equal(result.books[0].stage,'outline');
    assert.deepEqual(result.books[1],active);
    assert.deepEqual((await pool.query('SELECT entries FROM book_outlines')).rows[0].entries,entries);
  } finally { await pool.end(); }
});

function fixture() {
  const book = {
    ...key, stage: 'comic', startedAt: 1, scannedAt: 2, outlinedAt: 3, done: 298, total: 298,
    sections: [{ key: '2', title: '이전 목차', state: 'pending' }],
  };
  const other = {
    folder: 'AI', filename: 'other.pdf', stage: 'comic',
    sections: [{ key: '0', title: '진행 중', state: 'waiting', jobId: 'other-job', startedAt: 5 }],
  };
  const batch = { id: 'batch', status: 'running', books: [other, book], updatedAt: 10 };
  const source = { entries: structuredClone(entries), source_size: '100', source_modified_at: 'v1', updated_at: new Date(1000) };
  const calls = [];
  const state = { batch, book, other, source, calls, releases: 0 };
  state.pool = { connect: async () => ({
    release() { state.releases++; },
    async query(sql, args) {
      const statement = sql.trim();
      calls.push({ statement, args });
      if (statement.includes('FROM study_comic_batch')) return { rows: [{ body: structuredClone(batch) }] };
      if (statement.includes('FROM book_outlines')) {
        assert.deepEqual(args, [key.folder, key.filename]);
        assert.match(statement, /b[.]available AND o[.]is_manually_edited IS TRUE/);
        assert.match(statement, /o[.]source_size=b[.]size AND o[.]source_modified_at=b[.]modified_at/);
        for (const table of ['study_comics', 'study_comicai_jobs', 'study_comic_jobs']) {
          assert.ok(statement.includes(`NOT EXISTS (SELECT 1 FROM ${table} WHERE folder=$1 AND filename=$2)`));
        }
        return { rows: state.source ? [structuredClone(state.source)] : [] };
      }
      if (statement.startsWith('LOCK TABLE') && state.lockError) throw state.lockError;
      assert.ok(/^(BEGIN|LOCK TABLE|COMMIT|ROLLBACK|UPDATE study_comic_batch SET body=)/.test(statement), statement);
      return { rows: [] };
    },
  }) };
  return state;
}

const writes = ({ calls }) => calls.filter(({ statement }) => /^UPDATE/.test(statement));

test('previews the current manual outline without requiring text-index rows for blank pages', async () => {
  const state = fixture();
  const before = structuredClone(state.batch);
  const result = await syncBatchOutline(state.pool, state.batch.id, 2);
  assert.deepEqual(result, {
    position: 2, hash: result.hash, applied: false, source: 'manual', before: 1,
    entries: entries.map(({ key, title, page }) => ({ key, title, page })),
  });
  assert.match(result.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(state.batch, before);
  assert.deepEqual(state.source.entries, entries);
  assert.deepEqual(writes(state), []);
  assert.ok(state.calls.every(({ statement }) => !statement.startsWith('LOCK TABLE')));
  assert.equal(state.releases, 1);
});

test('a current preview resets only the selected paused book and never writes the outline', async () => {
  const state = fixture();
  const { hash } = await syncBatchOutline(state.pool, state.batch.id, 2);
  await assert.rejects(syncBatchOutline(state.pool, state.batch.id, 2, hash), /Pause/);
  state.batch.status = 'paused';
  state.other.sections[0].checkAfter = 42;
  state.calls.length = 0;
  const result = await syncBatchOutline(state.pool, state.batch.id, 2, hash);
  assert.equal(result.applied, true);
  assert.deepEqual(state.calls.slice(0, 3).map(({ statement }) => statement), [
    'BEGIN ISOLATION LEVEL SERIALIZABLE',
    'LOCK TABLE study_comic_batch IN SHARE ROW EXCLUSIVE MODE NOWAIT',
    'LOCK TABLE study_comics, study_comicai_jobs, study_comic_jobs IN SHARE MODE NOWAIT',
  ]);
  assert.match(state.calls[4].statement, /FOR UPDATE OF b, o NOWAIT/);
  assert.equal(writes(state).length, 1);
  const saved = JSON.parse(writes(state)[0].args[0]);
  assert.equal(saved.status, 'paused');
  assert.deepEqual(saved.books[0], state.other);
  const { sections, outlinedAt, ...retained } = state.book;
  assert.deepEqual(saved.books[1], { ...retained, stage: 'outline' });
  assert.deepEqual(state.source.entries, entries);
});

test('changing the selected queue or manual outline invalidates the preview hash', async () => {
  const state = fixture();
  const { hash } = await syncBatchOutline(state.pool, state.batch.id, 2);
  state.batch.status = 'paused';
  state.book.sections[0].title = '다른 이전 목차';
  await assert.rejects(syncBatchOutline(state.pool, state.batch.id, 2, hash), /Preview changed/);
  state.book.sections[0].title = '이전 목차';
  state.source.entries[1].title = '프리뷰 뒤의 교정';
  await assert.rejects(syncBatchOutline(state.pool, state.batch.id, 2, hash), /Preview changed/);
  state.source = null;
  await assert.rejects(syncBatchOutline(state.pool, state.batch.id, 2, hash), /manually edited outline/);
  assert.deepEqual(writes(state), []);
  assert.equal(state.calls.at(-1).statement, 'ROLLBACK');
});

test('rejects incomplete OCR, started sections and invalid or unlinked manual entries', async () => {
  for (const patch of [
    { done: 294 }, { total: 0 }, { stage: 'outline' }, { sections: [] },
    { sections: [{ state: 'pending', startedAt: 2 }] },
    { sections: [{ state: 'pending', jobId: 'already-started' }] },
    { sections: [{ state: 'pending', finishedAt: 2, retry: true }] },
    { sections: [{ state: 'waiting' }] },
  ]) {
    const state = fixture();
    Object.assign(state.book, patch);
    await assert.rejects(syncBatchOutline(state.pool, state.batch.id, 2), /untouched book/);
    assert.deepEqual(writes(state), []);
  }
  for (const invalid of [
    [],
    [entries[0], { ...entries[1], key: entries[0].key }],
    [entries[0], { ...entries[1], page: null }],
    [entries[0], { ...entries[1], page: 7 }],
    [entries[0], { ...entries[1], page: 299 }],
    [entries[0], { ...entries[1], title: '   ' }],
    [entries[0], { ...entries[1], key: 'bad key' }],
  ]) {
    const state = fixture();
    state.source.entries = invalid;
    await assert.rejects(syncBatchOutline(state.pool, state.batch.id, 2), /Every manual outline entry/);
    assert.deepEqual(writes(state), []);
  }
});

test('rejects a concurrent write without waiting to update the queue', async () => {
  const state = fixture();
  state.batch.status = 'paused';
  const { hash } = await syncBatchOutline(state.pool, state.batch.id, 2);
  state.lockError = new Error('lock not available');
  await assert.rejects(syncBatchOutline(state.pool, state.batch.id, 2, hash), /lock not available/);
  assert.deepEqual(writes(state), []);
  assert.equal(state.calls.at(-1).statement, 'ROLLBACK');
});
