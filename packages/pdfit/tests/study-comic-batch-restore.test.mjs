import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {mergeBatchResult, recoverPendingBatchPublications, submitStudyBatch} from '../dist/server/study-comic/batchRouter.js';
import {createBatchPrepare} from '../dist/server/study-comic/batchPrepare.js';
import {advance, BatchConflict, controlBatch, preparationSnapshot} from '../dist/server/study-comic/batchState.js';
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

const originalId = '01899450-5d14-7372-85d0-345b30229b46';
const childId = '01899450-5d14-7372-85d0-345b30229b47';
const oldPublicationId = '01899450-5d14-7372-85d0-345b30229b45';
const manualRetry = {...action, jobId: originalId};

function publicationFixture({imported = true, published = true, revision = 'current', originalKey = '1', kind = 'production', books = []} = {}) {
  let stored = initial();
  stored.books.push(...books);
  const location = {folder:'AI', filename:'book.pdf', key:'1', kind:'production'};
  stored.books[0].sections[0].jobId = originalId;
  const links = [
    {...location, id:oldPublicationId, job_order:1, imported:true, revision:'current'},
    {...location, id:originalId, job_order:2, imported:false, key:originalKey, revision:null},
    {...location, id:childId, job_order:3, imported, revision, kind},
  ];
  const lookups = [];
  const queries = [];
  const matches = (link, retry) => link.folder === retry.folder && link.filename === retry.filename && link.key === retry.key;
  const pool = {connect: async () => ({release() {}, async query(sql, args) {
    queries.push(sql);
    if (sql.includes('SELECT body FROM study_comic_batch')) return {rows:[{body:structuredClone(stored)}]};
    if (sql.includes('jsonb_to_recordset')) {
      assert.match(sql, /original\.id = target\."originalId"/);
      assert.match(sql, /ORDER BY job_order DESC LIMIT 1\s+\) latest ON latest\.kind = 'production' AND latest\.imported/);
      assert.match(sql, /stored\.published IS NOT NULL AND latest\.published_revision = stored\.published_revision/);
      const requested = JSON.parse(args[0]);
      lookups.push(requested);
      return {rows:requested.flatMap(retry => {
        if (!links.some(link => matches(link, retry) && link.id === retry.originalId && link.kind === 'production')) return [];
        const latest = links.filter(link => matches(link, retry)).sort((a,b) => b.job_order - a.job_order)[0];
        return published && latest?.imported && latest.kind === 'production' && latest.revision === 'current'
          ? [{position:retry.position, id:latest.id}] : [];
      })};
    }
    if (sql.includes('INSERT INTO study_comic_batch(')) stored = JSON.parse(args[0]);
    return {rows:[]};
  }})};
  return {pool, lookups, queries, read: () => structuredClone(stored)};
}

const failedScan = {folder:'AI', filename:'6.pdf', stage:'failed', failedStage:'ocr', startedAt:42, attempts:1,
  done:70, total:92, detail:'ocr-error:page=71'};
const retryPreparation = (batch, bookIndex) => {
  const {failedStage, startedAt, detail} = batch.books[bookIndex];
  return {action:'retryPreparation', id:batch.id, bookIndex, failedStage, startedAt, detail};
};
const preparePick = batch => selectNext({lane:'prepare', batch:preparationSnapshot(batch)});

test('queued preparation retries survive an in-flight OCR merge and wait through its outline in book order', async () => {
  const books = Array.from({length:11}, (_, i) => ({folder:'AI', filename:(i+2)+'.pdf', stage:'done'}));
  books[4] = {...failedScan, checkAfter:123};
  books[5] = {...failedScan, filename:'7.pdf', detail:'ocr-missing-pages:page=2'};
  books[6] = {...failedScan, filename:'8.pdf', failedStage:'outline', detail:'outline-read-failed', scannedAt:84};
  books[9] = {folder:'AI', filename:'11.pdf', stage:'ocr', startedAt:80, done:4, total:100};
  books[10] = {folder:'AI', filename:'12.pdf', stage:'ocr'};
  const {pool, read, lookups} = publicationFixture({books});
  const snapshot = read();
  const active = preparePick(snapshot);
  assert.equal(active.book, 10);
  const before = JSON.stringify(snapshot.books[10]);
  await advance(snapshot, active, {prepare:async () => {
    for (const index of [7, 6, 5]) await submitStudyBatch(pool, {}, [], retryPreparation(snapshot, index));
    return {state:'waiting', done:5, total:100};
  }});
  const batch = mergeBatchResult(read(), active, before, snapshot.books[10]);
  assert.equal(batch.books[10].done, 5);
  assert.deepEqual(lookups, []);
  assert.deepEqual(batch.books[5], {folder:'AI', filename:'6.pdf', stage:'ocr', done:70, total:92,
    detail:'retry-preparation', startedAt:batch.books[5].startedAt});
  assert.ok(batch.books[5].startedAt > 42);
  assert.equal(batch.books[7].scannedAt, 84);
  controlBatch(batch, 'pause');
  assert.equal(preparePick(batch), null);
  controlBatch(batch, 'resume');
  const calls = [];
  const deps = {prepare:async ({filename}, stage) => {
    calls.push([filename, stage]);
    return {state:'done'};
  }, comics:{plan:async () => [{key:'1',title:'section'}]}};
  assert.deepEqual(preparePick(batch), active);
  batch.books[10].checkAfter = 0;
  for (let i = 0; i < 7; i++) await advance(batch, preparePick(structuredClone(batch)), deps);
  assert.deepEqual(calls, [['11.pdf','ocr'], ['11.pdf','outline'], ['6.pdf','ocr'], ['6.pdf','outline'],
    ['7.pdf','ocr'], ['7.pdf','outline'], ['8.pdf','outline']]);
  assert.equal(preparePick(batch).book, 11);
  assert.equal(batch.books[5].detail, undefined);
  assert.deepEqual(batch.books[0], snapshot.books[0]);
  assert.deepEqual(selectNext({lane:'comic',batch}), pick);
});

test('a preparation retry resumes once at the first uncovered page, including after a worker restart', async () => {
  const {pool, read} = publicationFixture({books:[failedScan]});
  const batch = await submitStudyBatch(pool, {}, [], retryPreparation(read(), 1));
  let job = {id:'last', status:'failed', startPage:1, failedPage:71, failure:'error'};
  const starts = [];
  const prepare = createBatchPrepare({
    pdfPageCount:async () => 92,
    listScanPages:async () => ({pages:Array.from({length:69}, (_, i) => i), blankPages:[69,72]}),
    scan:{get:() => job, start:(_folder, _filename, first) => {
      starts.push(first);
      return job = {id:'new', status:'running', startPage:first, pageCount:92, processedPages:0};
    }},
  }, {});
  // A restarted scanner may report the last failed job once before its ordinary retry.
  for (let i = 0; i < 3; i++) {
    batch.books[1].checkAfter = 0;
    await advance(batch, preparePick(batch), {prepare});
  }
  assert.deepEqual(starts, [71]);
  assert.equal(batch.books[1].done, 71);
  assert.equal(batch.books[1].stage, 'ocr');
  assert.equal(batch.books[1].detail, undefined);
});

test('preparation retry checks the locked failure and rotates the start token on identical failures', async () => {
  const {pool, read} = publicationFixture({books:[{...failedScan, startedAt:Date.now()+10000}]});
  const original = read();
  const request = retryPreparation(original, 1);
  for (const patch of [{id:'other'}, {bookIndex:0}, {bookIndex:2}, {bookIndex:-1}, {bookIndex:'1'},
    {bookIndex:1.1}, {startedAt:42}, {failedStage:'outline'}, {detail:'ocr-error:page=72'}]) {
    await assert.rejects(submitStudyBatch(pool, {}, [], {...request,...patch}), BatchConflict);
  }
  assert.deepEqual(read(), original);
  const saved = await submitStudyBatch(pool, {}, [], request);
  assert.ok(saved.books[1].startedAt > request.startedAt);
  await assert.rejects(submitStudyBatch(pool, {}, [], request), BatchConflict);
  const failedAgain = {...failedScan, startedAt:saved.books[1].startedAt};
  const next = publicationFixture({books:[failedAgain]});
  await assert.rejects(submitStudyBatch(next.pool, {}, [], request), BatchConflict);
  for (const patch of [{stage:'ocr'}, {sections:[{state:'done'}]}, {startedAt:0}, {failedStage:'comic'},
    {detail:' '}, {detail:'ocr-cancelled'}, {detail:'outline-deleted'}, {detail:'outline-source-changed'}]) {
    const target = publicationFixture({books:[{...failedScan,...patch}]});
    await assert.rejects(submitStudyBatch(target.pool, {}, [], retryPreparation(target.read(), 1)), BatchConflict);
  }
  await submitStudyBatch(next.pool, {}, [], {action:'pause',id:request.id});
  await assert.rejects(submitStudyBatch(next.pool, {}, [], retryPreparation(next.read(), 1)), BatchConflict);
});

test('a manual retry acknowledges the matching latest publication even while a sibling is waiting', async () => {
  const {pool, queries, lookups, read} = publicationFixture();
  const sibling = read().books[0].sections[1];
  const result = await submitStudyBatch(pool, {}, [], manualRetry);
  const [recovered, active] = result.books[0].sections;
  assert.equal(recovered.state, 'done');
  assert.equal(recovered.jobId, childId);
  assert.equal(recovered.retry, false);
  assert.ok(recovered.finishedAt > 42);
  assert.deepEqual(active, sibling);
  assert.deepEqual(selectNext({lane:'comic', batch:result}), pick);
  assert.deepEqual(read(), result);
  assert.deepEqual(lookups, [[{position:0, folder:'AI', filename:'book.pdf', key:'1', originalId}]]);
  assert.ok(queries.findIndex(sql => sql.startsWith('LOCK TABLE')) < queries.findIndex(sql => sql.includes('jsonb_to_recordset')));
  await assert.rejects(submitStudyBatch(pool, {}, [], manualRetry), BatchConflict);
  assert.equal(lookups.length, 1);
});

test('a newer partial, unrelated, or revision-mismatched job leaves the original retry pending', async () => {
  for (const evidence of [{imported:false}, {published:false}, {revision:null}, {revision:'old'}, {originalKey:'different'}, {kind:'episode'}]) {
    const {pool} = publicationFixture(evidence);
    const result = await submitStudyBatch(pool, {}, [], manualRetry);
    assert.deepEqual(result.books[0].sections[0], {key:'1', title:'앞 절', jobId:originalId, state:'pending', retry:true, retryStages:['layout']});
    assert.deepEqual(selectNext({lane:'comic', batch:result}), pick);
  }
});

test('a previously queued manual retry is reconciled before worker selection from the locked current row', async () => {
  const fixture = publicationFixture({imported:false});
  const snapshot = await submitStudyBatch(fixture.pool, {}, [], manualRetry);
  // Simulate a publication that committed after a prior retry was already queued.
  const complete = publicationFixture();
  const pool = {connect: async () => {
    const connection = await complete.pool.connect();
    return {...connection, async query(sql, args) {
      if (sql.includes('SELECT body FROM study_comic_batch')) return {rows:[{body:structuredClone(snapshot)}]};
      return connection.query(sql, args);
    }};
  }};
  const result = await recoverPendingBatchPublications(pool, snapshot);
  assert.equal(result.books[0].sections[0].state, 'done');
  assert.equal(result.books[0].sections[0].jobId, childId);
  assert.deepEqual(result.books[0].sections[1], snapshot.books[0].sections[1]);
  assert.equal(snapshot.books[0].sections[0].state, 'pending');
  assert.deepEqual(selectNext({lane:'comic', batch:result}), pick);
  assert.deepEqual(complete.read(), result);

  const replacement = publicationFixture();
  const current = await recoverPendingBatchPublications(replacement.pool, snapshot);
  assert.equal(current.books[0].sections[0].state, 'failed');
  assert.equal(replacement.lookups.length, 0);
});

test('PostgreSQL verifies the latest publication for manual retries and preserves the automatic retry',
  {skip: !process.env.PDFIT_TEST_DATABASE_URL}, async () => {
    const pool = new pg.Pool({connectionString:process.env.PDFIT_TEST_DATABASE_URL, max:1});
    const automaticId = '01899450-5d14-7372-85d0-345b30229b48';
    const automaticChildId = '01899450-5d14-7372-85d0-345b30229b49';
    const revision = '01899450-5d14-7372-85d0-345b30229b50';
    const otherRevision = '01899450-5d14-7372-85d0-345b30229b51';
    const batch = initial();
    const [manual, automatic] = batch.books[0].sections;
    manual.jobId = originalId;
    Object.assign(automatic, {jobId:automaticId, retry:true, retryStages:['scenario'], checkAfter:100});
    try {
      await pool.query(`
        CREATE TEMP TABLE study_comic_batch(singleton boolean PRIMARY KEY, body jsonb);
        CREATE TEMP TABLE study_comicai_jobs(
          id uuid PRIMARY KEY, folder text, filename text, section_key text, kind text,
          imported boolean, published_revision uuid, job_order bigint
        );
        CREATE TEMP TABLE study_comics(
          folder text, filename text, section_key text, published jsonb, published_revision uuid,
          PRIMARY KEY (folder, filename, section_key)
        );
      `);
      await pool.query('INSERT INTO study_comic_batch VALUES (true,$1)', [batch]);
      await pool.query(`INSERT INTO study_comicai_jobs VALUES
        ($1,'AI','book.pdf','1','production',true,$6,1),
        ($2,'AI','book.pdf','1','production',false,NULL,2),
        ($3,'AI','book.pdf','1','production',true,$7,3),
        ($4,'AI','book.pdf','2','production',false,NULL,4),
        ($5,'AI','book.pdf','2','production',true,$6,5)
      `, [oldPublicationId, originalId, childId, automaticId, automaticChildId, revision, otherRevision]);
      await pool.query(`INSERT INTO study_comics VALUES
        ('AI','book.pdf','1','{}'::jsonb,$1), ('AI','book.pdf','2','{}'::jsonb,$1)`, [revision]);
      const read = async () => (await pool.query('SELECT body FROM study_comic_batch')).rows[0].body;
      const parents = async () => (await pool.query('SELECT * FROM study_comicai_jobs WHERE id IN ($1,$2) ORDER BY job_order',
        [originalId, automaticId])).rows;
      const originalJobs = await parents();

      const queued = await submitStudyBatch(pool, {}, [], manualRetry);
      assert.equal(queued.books[0].sections[0].state, 'pending');
      assert.equal(queued.books[0].sections[0].jobId, originalId);
      assert.deepEqual(queued.books[0].sections[1], automatic);
      assert.deepEqual(selectNext({lane:'comic', batch:queued}), pick);
      assert.deepEqual(await recoverPendingBatchPublications(pool, queued), queued);

      await pool.query('UPDATE study_comicai_jobs SET published_revision=$1, imported=false WHERE id=$2', [revision, childId]);
      assert.deepEqual(await recoverPendingBatchPublications(pool, queued), queued);
      await pool.query('UPDATE study_comicai_jobs SET imported=true WHERE id=$1', [childId]);
      await pool.query('UPDATE study_comicai_jobs SET section_key=$1 WHERE id=$2', ['other', originalId]);
      assert.deepEqual(await recoverPendingBatchPublications(pool, queued), queued);
      await pool.query('UPDATE study_comicai_jobs SET section_key=$1 WHERE id=$2', ['1', originalId]);

      const recovered = await recoverPendingBatchPublications(pool, queued);
      assert.equal(recovered.books[0].sections[0].state, 'done');
      assert.equal(recovered.books[0].sections[0].jobId, childId);
      assert.deepEqual(recovered.books[0].sections[1], automatic);
      assert.deepEqual(await read(), recovered);
      assert.deepEqual(await parents(), originalJobs);
      assert.deepEqual(selectNext({lane:'comic', batch:recovered}), pick);

      await pool.query('UPDATE study_comic_batch SET body=$1', [batch]);
      const immediate = await submitStudyBatch(pool, {}, [], manualRetry);
      assert.equal(immediate.books[0].sections[0].state, 'done');
      assert.equal(immediate.books[0].sections[0].jobId, childId);
      assert.deepEqual(immediate.books[0].sections[1], automatic);
      assert.deepEqual(await read(), immediate);
      assert.deepEqual(await parents(), originalJobs);
    } finally {
      await pool.end();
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
