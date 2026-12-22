import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createOcrService } from '../dist/server/ocr/ocrService.js';
import { generateSummary, summaryMessages, summarySentences } from '../dist/server/page-speech/summary.js';
import { pageOcrModel } from '../dist/front/model/pageOcr.js';
import { pageSummaryModel } from '../dist/front/model/pageSummary.js';
import { pageSpeechModel } from '../dist/front/model/pageSpeech.js';
import { parseSummary } from '../dist/common/protocol/ocr/summary.js';
import { parsePageSpeechSentences } from '../dist/common/protocol/ocr/speech.js';
import { pageSummaryMessages } from '../dist/front/i18n/pageSummaryMessages.js';

const page = { folder: 'Fixtures', filename: 'Water.pdf', pageIndex: 1 };
const signal = new AbortController().signal;
const tick = () => new Promise(setImmediate);
function fixture(texts) {
  const records = texts.map((text, pageIndex) => text === null ? null : {
    pageIndex, pageCount: texts.length, source: text ? 'text-layer' : 'blank', text,
  });
  const open = () => createOcrService({
    catalogPath: () => '/water.pdf',
    catalog: {
      book: async () => ({ stamp: '1-1' }), pageCount: async () => texts.length,
      read: async (_, index) => structuredClone(records[index]),
      write: async (_, stamp, index, value) => { records[index] = structuredClone(value); },
    },
    submit: () => assert.fail('Summary must never run OCR'),
  });
  return { records, open };
}

test('only existing neighbors are required, blank neighbors count, the target needs text', async () => {
  const ocr = fixture([null, 'Middle.', null]).open();
  const source = await ocr.summarySource(page);
  assert.deepEqual(source.missing, [1, 3]);
  assert.deepEqual((await ocr.summarySource({ ...page, pageIndex: 0 })).missing, [1]);
  assert.deepEqual((await ocr.summarySource({ ...page, pageIndex: 2 })).missing, [3]);
  assert.deepEqual((await fixture(['', 'Middle.', '']).open().summarySource(page)).missing, []);
  assert.deepEqual((await fixture(['First.', '', 'Last.']).open().summarySource(page)).missing, [2]);
  const single = await fixture(['Only.']).open().summarySource({ ...page, pageIndex: 0 });
  assert.deepEqual(single.missing, []);
  assert.deepEqual(single.pages, [{ page: 1, position: 'current', text: 'Only.' }]);
  await assert.rejects(ocr.saveSummary(page, source.context, null, ['Test'], signal), { status: 409 });
});

test('summary revisions fence concurrent edits, generation after OCR changes and cache writes', async () => {
  const { open, records } = fixture(['Before.', 'Here.', 'After.']);
  const ocr = open();
  const { context } = await ocr.summarySource(page);
  const original = await ocr.getCachedPage(page.folder, page.filename, 1);
  const script = await ocr.savePageSpeechScript(page.folder, page.filename, 1, original.revision, null, ['Here.']);
  const first = await ocr.saveSummary(page, context, null, ['One.', 'Two.'], signal);
  assert.deepEqual((await open().summarySource(page)).summary.sentences, first.sentences);
  const read = await open().getCachedPage(page.folder, page.filename, 1);
  assert.equal(read.revision, original.revision);
  assert.equal('summary' in read, false);
  const second = await ocr.saveSummary(page, context, first.scriptRevision, ['One.', 'Three.'], signal);
  assert.equal(first.lineIds[0], second.lineIds[0]);
  assert.notEqual(first.lineIds[1], second.lineIds[1]);
  assert.equal(records[1].speech.scriptRevision, script.scriptRevision);
  await assert.rejects(ocr.saveSummary(page, context, first.scriptRevision, ['Old.'], signal), { status: 409 });
  records[2].text = 'Changed.';
  await assert.rejects(ocr.saveSummary(page, context, second.scriptRevision, ['Old.'], signal), { status: 409 });
  await ocr.savePageText(page.folder, page.filename, 1, original.revision, 'Edited.');
  const latest = await open().summarySource(page);
  assert.notEqual(latest.context, latest.summary.context);
  assert.deepEqual(latest.summary.sentences, second.sentences);
  await assert.rejects(ocr.saveSummary(page, latest.context, second.scriptRevision, ['Stale.'], AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(records[1].summary.scriptRevision, second.scriptRevision);
});

test('prompt separates full inputs and long answers use spoken sentences', async () => {
  const long = '가'.repeat(14000);
  const { pages } = await fixture([long, '여기.', '뒤.']).open().summarySource(page);
  const messages = summaryMessages(pages);
  assert.deepEqual(JSON.parse(messages[1].content).pages.map(p => [p.position, p.text]),
    [['previous', long], ['current', '여기.'], ['next', '뒤.']]);
  assert.match(messages[0].content, /analogies, metaphors/);
  const options = {
    resolveModel: async () => ({ baseUrl: 'http://fixture/v1', model: 'test' }),
    request: async (_, init) => {
      assert.deepEqual(JSON.parse(init.body).messages, messages);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ sentences: [long, '첫 문장. 다음 문장.'] }) } }] });
    },
  };
  const sentences = await generateSummary(pages, options, signal);
  assert.deepEqual(sentences, [long, '첫 문장.', '다음 문장.']);
  assert.equal(parsePageSpeechSentences(sentences), null);
  const summary = { context: 'a'.repeat(64), sentences, scriptRevision: randomUUID(), lineIds: sentences.map(() => randomUUID()) };
  assert.deepEqual(parseSummary(summary).sentences, sentences);
  assert.deepEqual(summarySentences('한 줄. 두 줄.\n\n세 줄.'), ['한 줄.', '두 줄.', '세 줄.']);
  assert.throws(() => summarySentences('  \n '));
});

test('switching tabs aborts script generation and summary playback before audio opens without starting scans or lookahead', async t => {
  const context = 'c'.repeat(64);
  const summary = { context, scriptRevision: randomUUID(), sentences: ['Saved.'], lineIds: [randomUUID()] };
  const calls = [];
  t.after(pageOcrModel.close);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, ...init });
    if (url.endsWith('/script/status')) return Response.json({ sentences: null, scriptRevision: null });
    if (url.endsWith('/summary/status')) return Response.json({ context, summary, missing: [] });
    if (!init.body) return Response.json({
      text: 'Text.', source: 'text-layer', revision: context, pageIndex: 1, cached: true, durationMs: 1, pageCount: 3,
    });
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  });
  pageOcrModel.open(page.folder, page.filename, 2, 3);
  await tick();
  const manual = pageOcrModel.generateSpeechScript();
  pageOcrModel.readAloud();
  const request = calls.at(-1);
  assert.match(request.url, /\/script$/);
  pageOcrModel.selectTab('summary');
  await manual;
  await tick();
  assert.equal(request.signal.aborted, true);
  assert.equal(pageSpeechModel.state.status, 'idle');
  assert.equal(pageSummaryModel.playable, true);
  const start = calls.length;
  pageOcrModel.generateSpeechScript();
  pageOcrModel.scanPage();
  pageOcrModel.readAloud(() => assert.fail('no advance'));
  const playback = calls.at(-1);
  assert.match(playback.url, /\/summary\/audio$/);
  assert.equal(JSON.parse(playback.body).expectedScriptRevision, summary.scriptRevision);
  assert.equal(calls.length, start + 1);
  pageOcrModel.selectTab('ocr');
  await tick();
  assert.equal(playback.signal.aborted, true);
  assert.equal(pageSpeechModel.state.status, 'idle');
  assert.equal(pageSummaryModel.value, undefined);
});

test('summary translations cover all twelve locales and preserve missing page numbers', () => {
  for (const [key, values] of Object.entries(pageSummaryMessages)) {
    assert.equal(values.length, 12);
    assert.ok(values.every(text => text.trim()));
    if (key.includes('missing')) assert.ok(values.every(text => text.includes('{pages}')));
  }
});

async function continuousFixture(t, intercept = () => undefined, count = 4) {
  const previous = globalThis.Audio;
  const audio = [], requests = [], visited = [];
  globalThis.Audio = class {
    constructor() { audio.push(this); }
    async play() { this.paused = false; }
    pause() { this.paused = true; }
    removeAttribute() {}
    load() {}
    end() { this.ended = true; this.onended(); }
  };
  t.after(() => {
    pageOcrModel.close();
    if (previous) globalThis.Audio = previous;
    else delete globalThis.Audio;
  });
  const context = 'd'.repeat(64);
  const summary = text => ({ context, scriptRevision: randomUUID(), sentences: [text], lineIds: [randomUUID()] });
  const saved = [summary('First.')];
  const stream = (...events) => new Response([...events, { type: 'done' }]
    .map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''), { headers: { 'Content-Type': 'text/event-stream' } });
  t.mock.method(globalThis, 'fetch', async (url, { body, signal }) => {
    if (!body) return Response.json(null);
    const input = JSON.parse(body);
    const index = input.pageIndex;
    const path = url.split('/summary').at(-1);
    requests.push({ path, index, signal, input });
    const override = await intercept(requests.at(-1));
    if (override) return override;
    if (path === '/status') return Response.json({ context, summary: saved[index] ?? null, missing: index === 2 ? [4] : [] });
    if (path === '') {
      saved[index] = summary('Generated.');
      return stream();
    }
    if (path === '/audio') return stream({ type: 'progress', index: 0, state: 'received' },
      { type: 'audio', data: 'QUJD' }, { type: 'chunk' });
    throw new Error(url);
  });
  pageOcrModel.open(page.folder, page.filename, 1, count);
  pageOcrModel.selectTab('summary');
  await tick();
  return { saved, summary, audio, requests, visited, read: id => pageOcrModel.readAloud(n => visited.push(n), id) };
}

test('summary narration generates one page ahead, promotes audio once and stops at missing OCR', async t => {
  const { audio, requests, saved, visited, read } = await continuousFixture(t);
  read();
  await tick();
  assert.equal(pageSpeechModel.state.status, 'playing');
  assert.deepEqual(requests.map(r => [r.index, r.path]),
    [[0, '/status'], [0, '/audio'], [1, '/status'], [1, ''], [1, '/status'], [1, '/audio']]);
  assert.equal(requests[3].input.expected, null);
  assert.equal(requests[5].input.expectedScriptRevision, saved[1].scriptRevision);
  assert.equal(audio[1].paused, undefined);
  pageSpeechModel.pause();
  read();
  await tick();
  audio[0].end();
  await tick();
  assert.deepEqual(visited, [2]);
  assert.equal(pageSummaryModel.audioReady(saved[1].lineIds[0]), true);
  assert.equal(audio[1].paused, false);
  assert.equal(pageSpeechModel.state.status, 'playing');
  audio[1].end();
  await tick();
  assert.deepEqual(visited, [2, 3]);
  assert.deepEqual(pageSummaryModel.status.missing, [4]);
  assert.equal(pageSpeechModel.state.status, 'idle');
  assert.deepEqual(requests.slice(6).map(r => [r.index, r.path]), [[2, '/status']]);
});

test('line playback keeps the edited next summary and finishes on the last page', async t => {
  const { audio, requests, saved, summary, visited, read } = await continuousFixture(t, undefined, 2);
  saved[1] = summary('Edited.');
  read(saved[0].lineIds[0]);
  await tick();
  assert.equal(requests[1].input.fromLine.id, saved[0].lineIds[0]);
  audio[0].end();
  await tick();
  assert.equal(pageSummaryModel.value.sentences[0], 'Edited.');
  audio[1].end();
  await tick();
  assert.deepEqual(visited, [2]);
  assert.equal(pageSpeechModel.state.status, 'ready');
  assert.deepEqual(requests.map(r => r.path), ['/status', '/audio', '/status', '/audio']);
});

for (const action of ['stop', 'tab', 'close', 'move', 'wait']) {
  test('late next summary after playback ends: ' + action, async t => {
    const gate = Promise.withResolvers();
    const { audio, requests, visited, read } = await continuousFixture(t, r => r.path === '' ? gate.promise : undefined);
    read();
    await tick();
    const pending = requests.at(-1);
    assert.equal(pending.path, '');
    audio[0].end();
    assert.equal(pageSpeechModel.state.status, 'preparing');
    if (action === 'stop') pageOcrModel.stopSpeech();
    if (action === 'tab') pageOcrModel.selectTab('ocr');
    if (action === 'close') pageOcrModel.close();
    if (action === 'move') pageOcrModel.move(2);
    gate.resolve();
    await tick();
    assert.equal(pending.signal.aborted, action !== 'wait');
    assert.deepEqual(visited, action === 'wait' ? [2] : []);
    assert.equal(requests.filter(r => r.path === '/audio').length, action === 'wait' ? 2 : 1);
  });
}

test('next audio waits for current audio and switching tabs aborts the prefetch', async t => {
  const gate = Promise.withResolvers();
  const { requests, read } = await continuousFixture(t, r => {
    if (r.path !== '/audio') return;
    if (r.index) return new Promise(resolve => r.signal.addEventListener('abort', () => resolve(Response.error())));
    return new Response(new ReadableStream({ async start(controller) {
      await gate.promise;
      controller.enqueue(new TextEncoder().encode('data: {"type":"audio","data":"QUJD"}\n\ndata: {"type":"chunk"}\n\ndata: {"type":"done"}\n\n'));
      controller.close();
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
  });
  read();
  await tick();
  assert.deepEqual(requests.map(r => r.path), ['/status', '/audio', '/status', '', '/status']);
  gate.resolve();
  await tick();
  const pending = requests.at(-1);
  assert.equal(pending.path, '/audio');
  assert.equal(pending.index, 1);
  pageOcrModel.selectTab('ocr');
  assert.equal(pending.signal.aborted, true);
});

test('a change to the next page’s neighbor discards its prepared audio without stopping the current page', async t => {
  let missing = false;
  const { audio, requests, visited, read } = await continuousFixture(t, r =>
    missing && r.index === 1 && r.path === '/status'
      ? Response.json({ context: 'a'.repeat(64), missing: [3], summary: null }) : undefined);
  read();
  await tick();
  const prefetched = requests.at(-1);
  assert.equal(prefetched.path, '/audio');
  missing = true;
  pageOcrModel.invalidate({ ...page, pageIndex: 2, revision: null, scan: false });
  assert.equal(prefetched.signal.aborted, true);
  assert.equal(pageSpeechModel.state.status, 'playing');
  audio[0].end();
  await tick();
  assert.deepEqual(visited, [2]);
  assert.deepEqual(pageSummaryModel.status.missing, [3]);
  assert.equal(pageSpeechModel.state.status, 'idle');
});

test('a generation failure leaves the next page available for manual retry', async t => {
  const { audio, requests, visited, read } = await continuousFixture(t, r =>
    r.path === '' ? Response.json({ code: 'llm_unavailable' }, { status: 503 }) : undefined);
  read();
  await tick();
  assert.equal(pageSummaryModel.error, undefined);
  audio[0].end();
  await tick();
  assert.deepEqual(visited, [2]);
  assert.equal(pageSummaryModel.error, 'llm_unavailable');
  assert.deepEqual(pageSummaryModel.status.missing, []);
  assert.equal(requests.filter(r => r.path === '/audio').length, 1);
  assert.equal(pageSpeechModel.state.status, 'idle');
});

test('summary fallback applies the same audio budget per sentence as streaming', async t => {
  const { fetchPageSpeech } = await import('../dist/front/api/pageSpeech.js');
  const chunk = 'data: ' + JSON.stringify({ type: 'audio', data: Buffer.alloc(32768).toString('base64') }) + '\n\n';
  const summary = { context: 'c'.repeat(64), scriptRevision: randomUUID(), sentences: ['A', 'B'], lineIds: [randomUUID(), randomUUID()] };
  const input = { ...page, summary, revision: summary.context };
  let batches = [288, 288];
  t.mock.method(globalThis, 'fetch', async () => new Response(batches.map(n =>
    chunk.repeat(n) + 'data: {"type":"chunk"}\n\n').join('') + 'data: {"type":"done"}\n\n',
    { headers: { 'content-type': 'text/event-stream' } }));
  const result = await fetchPageSpeech(input, null, signal);
  assert.equal(result.audio?.size, 18 * 1024 * 1024);
  batches = [1];
  assert.equal((await fetchPageSpeech(input, null, signal)).error, 'speech_failed');
  batches = [513, 1];
  assert.equal((await fetchPageSpeech(input, null, signal)).error, 'speech_failed');
});
