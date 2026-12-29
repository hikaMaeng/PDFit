import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { ViewerOpeningModel } from '../dist/front/model/viewerOpening.js';
import { fetchChunkManifest } from '../dist/front/viewer/chunks/http.js';
import { splitExternal } from '../dist/front/viewer/chunks/splitExternal.js';
import { pdfium } from '../dist/server/pdf-chunks/pdfium.js';
import { ChunkPreparation } from '../dist/server/pdf-chunks/preparation.js';
import { pdfitMessage } from '../dist/front/i18n/messages.js';

const url = '/api/folders/A/files/a.pdf?pageEditRevision=r';
const manifest = { revision: 'r', generation: 'a'.repeat(64), pageCount: 1, chunkSize: 20,
  chunks: [{id: 1, start: 1, end: 1}], pages: [{index: 0, widthPts: 100, heightPts: 200, rotation: 0}] };
const headers = { 'Content-Type': 'application/x-ndjson' };

test('an open remains locked through split packets and heartbeats until a validated manifest arrives', async t => {
  const opening = new ViewerOpeningModel();
  const stages = [];
  const ready = Promise.withResolvers();
  opening.subscribeProgress(() => {
    const stage = opening.getProgress()?.stage;
    stages.push(stage);
    if (stage === 'splitting') ready.resolve();
  });
  let send;
  const stream = new ReadableStream({ start(controller) {
    send = text => controller.enqueue(new TextEncoder().encode(text));
  } });
  const fetch = t.mock.method(globalThis, 'fetch', async path => {
    assert.match(path, /chunks\/manifest/);
    return new Response(stream, { headers });
  });
  const pending = fetchChunkManifest(url, new AbortController().signal, opening.preparing);
  send('{"stage":"queued"}\n\n{"stage":"inspec');
  send('ting"}\n{"stage":"splitting","completed":0,"total":1,"pages":1,"start":1,"end":1}\n');
  await ready.promise;
  opening.navigate(17);
  assert.equal(opening.locked, true);
  assert.deepEqual(stages, ['queued','inspecting','splitting']);
  send('{"stage":"publishing","completed":1,"total":1,"pages":1,"start":1,"end":1}\n' + JSON.stringify(manifest) + '\n');
  assert.deepEqual(await pending, manifest);
  opening.showChunks();
  assert.equal(opening.page, 17);
  assert.equal(opening.getProgress(), undefined);
  assert.equal(opening.locked, false);
  assert.equal(fetch.mock.callCount(), 1);
});

test('a failed, truncated or unversioned open cannot request an original PDF', async t => {
  const replies = ['{"stage":"queued"}\n', '{"code":"unsupported","status":422}\n', '{"code":"conflict","status":409}\n'];
  const fetch = t.mock.method(globalThis, 'fetch', async path => {
    assert.match(path, /chunks\/manifest/);
    return new Response(replies.shift(), { headers });
  });
  for (const status of [422,422,409]) {
    await assert.rejects(fetchChunkManifest(url, new AbortController().signal, () => {}), {status});
  }
  await assert.rejects(fetchChunkManifest('/book.pdf', new AbortController().signal, assert.fail), {status:409});
  assert.equal(fetch.mock.callCount(), 3);
});

test('repair counts reused chunks, samples real worker completions and detaches a closed tab', async t => {
  t.mock.timers.enable({apis:['setInterval']});
  const job = new ChunkPreparation();
  const abort = new AbortController();
  const first = [], second = [];
  const pending = job.wait(p => first.push(p), abort.signal);
  job.inspect();
  const completed = job.split([{start:21,end:40},{start:61,end:62}], 4, 62);
  abort.abort();
  await assert.rejects(pending, {name:'AbortError'});
  const remaining = job.wait(p => second.push(p), new AbortController().signal);
  Atomics.add(completed, 0, 1);
  t.mock.timers.tick(100);
  assert.deepEqual(second.at(-1), {stage:'splitting', start:61, end:62, completed:3, total:4, pages:62});
  Atomics.add(completed, 0, 1);
  job.publishing();
  job.finish('ready');
  assert.equal(await remaining, 'ready');
  assert.equal(first.at(-1).completed, 2);
  assert.equal(second.at(-1).stage, 'publishing');
  assert.equal(second.at(-1).completed, 4);
  for (const language of ['en','ko','zh','es','hi','ar','fr','pt','ru','ms','bn','ja']) {
    const text = pdfitMessage(language, 'viewer.pdf.completed.status', second[1]);
    assert.match(text, /3/);
    assert.match(text, /4/);
    assert.doesNotMatch(text, /[{}]/);
  }
});

test('read-only sources also produce distinct 20-page chunks before opening', async () => {
  const doc = await PDFDocument.create();
  for (let i=0; i<42; i++) doc.addPage([100+i,300]);
  const progress = [];
  const { manifest, blobs } = splitExternal(await pdfium(), await doc.save(), p => progress.push(p));
  assert.deepEqual(manifest.chunks.map(c => c.end), [20,40,42]);
  assert.deepEqual(progress.map(p => p.completed), [0,1,2,3]);
  assert.equal(manifest.pages[41].widthPts, 141);
  const counts = await Promise.all(blobs.map(async blob => (await PDFDocument.load(await blob.arrayBuffer())).getPageCount()));
  assert.deepEqual(counts, [20,20,2]);
});
