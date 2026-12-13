import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskScheduler } from '../dist/server/tasks/taskScheduler.js';
import { selectNext } from '../dist/server/study-comic/batch.worker.js';
import { startBatch, controlBatch, settleBatch, advance } from '../dist/server/study-comic/batchState.js';

const books = ['가.pdf', '나.pdf'].map(filename => ({folder:'AI', filename}));
const sets = [{id:'world', episodeCount:3}];
const request = {tag:'LLM',language:'ko',setId:'world',books};
const start = (patch={}) => startBatch({...request,...patch}, sets, {listBooksByTag:async tag => tag === 'LLM' ? books : []});
const run = async (batch, lane, deps) => {
  const pick = selectNext({batch, lane});
  assert.ok(pick);
  await advance(batch, pick, deps);
  settleBatch(batch);
};
const done = async () => ({state:'done'});
const deps = {prepare:done, comics:{plan:async()=>[{key:'1',title:'첫 절'},{key:'2',title:'다음 절'}],run:done}};

test('start checks the complete local tag set, language, education set and strips injected progress', async () => {
  for (const patch of [{tag:'LLMOps'}, {language:'xx'}, {setId:'none'}, {books:[]}, {books:books.slice(1)},
    {books:[books[0],books[0]]},{books:[books[0],{...books[1],driveFileId:'foreign'}]}]) await assert.rejects(start(patch));
  const batch=await start({books:books.map(b=>({...b,stage:'done'})).reverse()});
  assert.equal(batch.books[0].filename,'나.pdf');
  assert.equal(batch.books[0].stage,'ocr');
  assert.equal(selectNext({batch,lane:'comic'}),null);
});

test('prepare in order, run only one comic at a time, pause and recover from the same saved ID',async()=>{
  let batch=await start();
  await run(batch,'prepare',deps);
  assert.equal(batch.books[0].stage,'outline');
  await run(batch,'prepare',deps);
  await run(batch,'comic',{...deps,comics:{run:async()=>({state:'waiting',jobId:'a'})}});
  const pick=selectNext({batch,lane:'comic'});
  assert.equal(pick.section,0);
  assert.equal(selectNext({batch,lane:'prepare'}).book,1);
  controlBatch(batch,'pause');
  assert.equal(selectNext({batch,lane:'comic'}),null);
  assert.throws(()=>controlBatch(batch,'retry'));
  batch=JSON.parse(JSON.stringify(batch));
  controlBatch(batch,'resume');
  await run(batch,'comic',{...deps,comics:{run:async(book,input)=>{
    assert.equal(input.jobId,'a'); assert.equal(book.key,'1');return done();
  }}});
  assert.equal(selectNext({batch,lane:'comic'}).section,1);
  await run(batch,'comic',deps);
  assert.equal(batch.books[0].stage,'done');
  assert.equal(batch.status,'running');
  for(const lane of ['prepare','prepare','comic','comic']) await run(batch,lane,deps);
  assert.equal(batch.status,'done');
});

test('failed scan cannot reach production and a later book can still progress',async()=>{
  const batch=await start();
  const incomplete={...deps,prepare:async()=>({state:'failed',done:19,total:20,detail:'ocr-missing-pages:page=7'})};
  await run(batch,'prepare',incomplete);
  batch.books[0].checkAfter=0;
  await run(batch,'prepare',incomplete);
  assert.equal(batch.books[0].stage,'failed');
  assert.equal(selectNext({batch,lane:'comic'}),null);
  for(const lane of ['prepare','prepare','comic','comic']) await run(batch,lane,deps);
  assert.equal(batch.status,'attention');
  controlBatch(batch,'retry');
  assert.equal(batch.books[0].stage,'ocr');
  assert.equal(batch.books[1].stage,'done');
});

test('bounded retries preserve a successful section, no immediate retry for cancellation or manual draft',async()=>{
  for(const reason of ['cancelled','manualDraft','review:image:reviewRejected']){
    const batch=await start();
    for(let i=0;i<4;i++)await run(batch,'prepare',deps);
    const fail={...deps,comics:{run:async()=>({state:'failed',detail:reason,jobId:'b'})}};
    await run(batch,'comic',fail);
    if(reason.includes('review')){
      assert.equal(batch.books[0].sections[0].retry,true);
      await run(batch,'comic',fail);
      assert.equal(batch.books[0].sections[0].state,'waiting');
      batch.books[0].sections[0].checkAfter=0;
      await run(batch,'comic',fail);
    }
    assert.equal(batch.books[0].sections[0].state,'failed');
    for(let i=0;i<3;i++)await run(batch,'comic',deps);
    assert.equal(batch.status,'attention');
    controlBatch(batch,'retry');
    assert.equal(batch.books[0].sections[1].state,'done');
    await run(batch,'comic',deps);
    assert.equal(batch.status,'done');
  }
});

test('a fully scanned later book can start while only the first scanner runs, without overtaking an active comic', async()=>{
  const batch=await start();
  let calls=0;
  const live={...deps,inspect:async()=>({done:9,total:9}),prepare:async(_,stage)=>{
    if(stage==='outline')return done();
    calls++;
    return {state:'waiting',done:1,total:10};
  }};
  for(let i=0;i<3;i++)await run(batch,'prepare',live);
  assert.equal(calls,1);
  assert.equal(batch.books[1].stage,'comic');
  await run(batch,'comic',{...deps,comics:{run:async()=>({state:'waiting',jobId:'b'})}});
  batch.books[0].checkAfter=0;
  for(let i=0;i<2;i++)await run(batch,'prepare',deps);
  assert.equal(batch.books[0].stage,'comic');
  assert.equal(selectNext({batch,lane:'comic'}).book,1);
});

test('saved batches rank the first useful chapter content per book without changing order or dropping supplements', async () => {
  const batch = await start();
  batch.books = Array.from({ length: 9 }, (_, index) => ({ folder: 'AI', filename: `${index + 1}.pdf`, stage: 'ocr' }));
  const legacy = (key, title) => ({ key, title, state: 'pending' });
  const transformers = [legacy('1', '지은이, 옮긴이 소개'), legacy('2', '옮긴이의 말'), legacy('3', '이 책에 대하여'),
    legacy('4', '감사의 말'), legacy('5.1', '트랜스포머 기초'), legacy('5.1.1', '토크나이저'), legacy('5.1.2', '토큰 임베딩')];
  const supervised = [legacy('0', '옮긴이 머리말'), legacy('1', '베타리더 후기'), legacy('2', '시작하며'), legacy('3', '감사의 글'),
    legacy('4', 'CHAPTER 01 서론'), legacy('5', '1.1 지도 학습'), legacy('6', '1.2 Introduction to Transformers')];
  Object.assign(batch.books[1], { stage: 'comic', sections: transformers });
  Object.assign(batch.books[8], { stage: 'comic', sections: supervised });
  const select = () => {
    const pick = selectNext({ batch, lane: 'comic' });
    return pick && [pick.book, pick.section];
  };
  Object.assign(transformers[0], { state: 'waiting', jobId: 'existing-introduction', checkAfter: Date.now() + 60000 });
  const before = JSON.stringify(batch);
  assert.deepEqual(select(), [1, 0]);
  assert.equal(JSON.stringify(batch), before);
  const complete = (book, index, finishedAt) => Object.assign(book[index], { state: 'done', finishedAt });
  complete(transformers, 0, 1);
  assert.deepEqual(select(), [1, 5]);
  complete(transformers, 5, 2);
  assert.deepEqual(select(), [8, 5]);
  complete(supervised, 5, 3);
  assert.deepEqual(select(), [1, 6]);
  complete(transformers, 6, 4);
  assert.deepEqual(select(), [8, 6]);
  complete(supervised, 6, 5);
  assert.deepEqual(select(), [1, 4]);
  complete(transformers, 4, 6);
  assert.deepEqual(select(), [8, 4]);
  complete(supervised, 4, 7);
  assert.deepEqual(select(), [8, 0]);
  assert.equal(transformers.length + supervised.length, 14);
  assert.equal(supervised[0].state, 'pending');
  assert.equal(transformers[0].jobId, 'existing-introduction');
});

test('one scheduler clock rechecks pending jobs without running another hourly plan and releases the account',async()=>{
  const scheduler=new TaskScheduler({concurrency:1,initialDelayMs:3600000,intervalMs:3600000});
  const scoped=scheduler.forAccount('sample');
  const batch=await start();
  let count=0;
  let ready;
  const two=new Promise(resolve=>{ready=resolve});
  const task={key:'next',payload:{batch,lane:'prepare'}};
  scoped.register({type:'study-batch',script:new URL('../dist/server/study-comic/batch.worker.js',import.meta.url),
    plan:async()=>[],continuation:()=>({task,afterMs:100}),onSettled(_,outcome){
      if(!outcome.ok){ready(outcome.error);return;}
      if(++count===2)ready(outcome.result.book);
    }});
  scheduler.start();
  try{
    assert.equal(scoped.submit('study-batch',task),'queued');
    assert.equal(await two,0);
    await scoped.stop();
    await new Promise(r=>setTimeout(r,160));
    assert.equal(count,2);
    assert.equal(scheduler.status().planCount,0);
  }finally{await scheduler.stop();}
});
