import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {mergeBatchResult, submitStudyBatch} from '../dist/server/study-comic/batchRouter.js';
import {BatchConflict} from '../dist/server/study-comic/batchState.js';
import {selectNext} from '../dist/server/study-comic/batch.worker.js';

const initial = () => ({
  id: 'same-queue', status: 'running', books: [{
    stage: 'comic', folder: 'AI', filename: 'book.pdf', sections: [
      {key: '1', title: '앞 절', jobId: 'earlier', state: 'failed', detail: 'layout:script:timeout', finishedAt: 42},
      {key: '2', title: '다음 절', jobId: 'active', state: 'waiting', detail: 'scenario'},
    ],
  }],
});
const action = {id:'same-queue', action:'retrySection', bookIndex:0, key:'1', jobId:'earlier', finishedAt:42};
const pick = {id:'same-queue', book:0, section:1};

test('a stale callback cannot overwrite a newer job or append to a different batch', () => {
  for (const change of [
    batch => { batch.id = 'new'; },
    batch => { batch.books[0].sections[1].jobId = 'replaced'; },
    batch => { batch.books[0].filename = 'other.pdf'; },
    batch => { batch.books[0].sections.pop(); },
  ]) {
    const batch = initial();
    const result = structuredClone(batch.books[0]);
    change(batch);
    const before = structuredClone(batch);
    assert.throws(() => mergeBatchResult(batch, pick, JSON.stringify(result), result), BatchConflict);
    assert.deepEqual(batch, before);
  }
});

test('a retry queued during a sibling publication survives the locked merge and runs next',
  {skip: !process.env.PDFIT_TEST_DATABASE_URL}, async () => {
    const pool = new pg.Pool({connectionString:process.env.PDFIT_TEST_DATABASE_URL, max:1});
    try {
      await pool.query('CREATE TEMP TABLE study_comic_batch(singleton boolean PRIMARY KEY,body jsonb)');
      await pool.query('INSERT INTO study_comic_batch VALUES (true,$1)', [initial()]);
      const load = async () => (await pool.query('SELECT body FROM study_comic_batch')).rows[0].body;
      const workerBook = (await load()).books[0];
      const before = JSON.stringify(workerBook);
      await submitStudyBatch(pool, {}, [], action);
      await assert.rejects(submitStudyBatch(pool, {}, [], action), BatchConflict);
      const current = await load();
      assert.deepEqual(selectNext({lane:'comic', batch:current}), pick);
      workerBook.sections[1].state = 'done';
      workerBook.stage = 'failed';
      const merged = mergeBatchResult(current, pick, before, workerBook);
      assert.equal(merged.status, 'running');
      assert.equal(merged.books[0].stage, 'comic');
      assert.equal(merged.books[0].sections[0].retry, true);
      assert.equal(merged.books[0].sections[1].state, 'done');
      merged.books[0].sections[0].priority = 'supplement';
      merged.books.push({stage:'comic', sections:[{key:'1.1', title:'다른 책 본문', priority:'body', state:'pending'}]});
      assert.deepEqual(selectNext({lane:'comic', batch:merged}), {id:merged.id, book:0, section:0});
    } finally {
      await pool.end();
    }
  });
