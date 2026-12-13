import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance } from '../dist/server/study-comic/batchState.js';
import { rebuildBatchOutline } from '../dist/server/study-comic/batchOutline.js';
import pg from 'pg';

test('polling the only active scan after the survey leaves an unchanged queue byte-stable', async () => {
  const book = { stage: 'ocr', startedAt: 1, done: 17, total: 19 };
  const batch = { books: [book, {stage:'ocr', checked:true}] };
  const before = JSON.stringify(batch);
  const ms = await advance(batch, {book:0}, {prepare: async () => ({ state:'waiting', done:17, total:19 })});
  assert.equal(ms, 20000);
  assert.equal(JSON.stringify(batch), before);
});

test('temporary source errors during plan construction keep the outline and allow one retry', async () => {
  for (const recover of [true,false]) {
    const book = {stage:'outline', startedAt:1};
    const batch = {books:[book]};
    const deps = {prepare:async()=>({state:'done'}), comics:{plan:async()=>{throw new Error('NAS unavailable');}}};
    assert.equal(await advance(batch,{book:0},deps),60000);
    assert.equal(book.stage,'outline');
    assert.equal(book.detail,'outline-plan-unavailable');
    book.checkAfter = 0;
    if(recover) deps.comics.plan = async()=>[{key:'1',title:'기초'}];
    await advance(batch,{book:0},deps);
    assert.equal(book.stage, recover ? 'comic' : 'failed');
    if (!recover) assert.equal(book.failedStage,'outline');
    else assert.equal(book.sections[0].key,'1');
  }
});

test('rebuilding requires the same preview, a paused queue and no manual changes or jobs',async()=>{
  const book={stage:'comic', total:2, done:2, startedAt:1, folder:'AI',filename:'study.pdf', sections:[{key:'0',state:'pending'}]};
  const current={id:'job', status:'running', books:[book]};
  let source={entries:[{key:'0',title:'old',depth:0,page:1}]};
  const writes=[];
  const pool={connect:async()=>({release(){},async query(sql,args) {
    if(sql.includes('SELECT body FROM study_comic_batch'))return {rows:[{body:structuredClone(current)}]};
    if(sql.includes('FROM book_outlines')) {
      assert.match(sql,/is_manually_edited IS FALSE/);
      assert.match(sql,/NOT EXISTS \(SELECT 1 FROM study_comicai_jobs/);
      return {rows:[source]};
    }
    if(sql.includes('FROM book_page_ocr_search'))return {rows:[{page:1,text:'1.1 학습 개요\n학습을 시작한다.'},{page:2,text:'1.2 응용 사례\n실험한다.'}]};
    if(sql.startsWith('UPDATE'))writes.push(args);
    return {rows:[]};
  }})};
  const {hash}=await rebuildBatchOutline(pool,'job',1);
  await assert.rejects(rebuildBatchOutline(pool,'job',1,hash));
  current.status='paused';
  await assert.rejects(rebuildBatchOutline(pool,'job',1,'old'));
  book.sections[0].state='waiting';
  await assert.rejects(rebuildBatchOutline(pool,'job',1,hash));
  book.sections[0].state='pending';
  assert.deepEqual(writes,[]);
  await rebuildBatchOutline(pool,'job',1,hash);
  assert.equal(writes.length,2);
  const saved=JSON.parse(writes[1][0]);
  assert.equal(saved.status,'paused');
  assert.equal(saved.books[0].stage,'outline');
  assert.equal(saved.books[0].sections,undefined);
  source=null;
  await assert.rejects(rebuildBatchOutline(pool,'job',1,hash));
  assert.equal(writes.length,2);
});

test('PostgreSQL protects a manual edit between preview and batch outline replacement',
  {skip: !process.env.PDFIT_TEST_DATABASE_URL},async()=>{
  const pool=new pg.Pool({connectionString:process.env.PDFIT_TEST_DATABASE_URL,max:1});
  const book={stage:'comic', total:2,done:2,startedAt:Date.now()-60000, folder:'AI',filename:'study.pdf',
    sections:[{key:'0',state:'pending'}]};
  try {
    await pool.query(`
      CREATE TEMP TABLE study_comic_batch(singleton boolean,body jsonb);
      CREATE TEMP TABLE books(folder text,filename text,size bigint,modified_at text,available boolean);
      CREATE TEMP TABLE book_outlines(folder text,filename text,source_size bigint,source_modified_at text,
        updated_at timestamptz,entries jsonb,is_manually_edited boolean);
      CREATE TEMP TABLE book_page_ocr_search(folder text,filename text,source_size bigint,source_modified_at text,
        page_index integer,body text,embedding_body text);
      CREATE TEMP TABLE study_comics(folder text,filename text);
      CREATE TEMP TABLE study_comic_jobs(folder text,filename text);
      CREATE TEMP TABLE study_comicai_jobs(folder text,filename text);
      INSERT INTO books VALUES ('AI','study.pdf',100,'v1',true);
      INSERT INTO book_outlines VALUES ('AI','study.pdf',100,'v1',now(),'[{"key":"0","title":"old","page":1,"depth":0}]',false);
      INSERT INTO book_page_ocr_search VALUES ('AI','study.pdf',100,'v1',0,'1.1 학습 개요',null),
        ('AI','study.pdf',100,'v1',1,'1.2 응용 사례',null)
    `);
    await pool.query('INSERT INTO study_comic_batch VALUES(true,$1)',[{id:'job',status:'paused',books:[book]}]);
    const preview=await rebuildBatchOutline(pool,'job',1);
    assert.equal(preview.entries.length,2);
    await pool.query('UPDATE book_outlines SET is_manually_edited=true');
    await assert.rejects(rebuildBatchOutline(pool,'job',1,preview.hash),/unedited/);
    await pool.query('UPDATE book_outlines SET is_manually_edited=false');
    await rebuildBatchOutline(pool,'job',1,preview.hash);
    assert.deepEqual((await pool.query('SELECT entries FROM book_outlines')).rows[0].entries,preview.entries);
    assert.equal((await pool.query('SELECT body FROM study_comic_batch')).rows[0].body.books[0].stage,'outline');
  } finally {await pool.end();}
});
