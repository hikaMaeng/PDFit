import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import express from 'express';
import { createPageSpeechRouter } from '../dist/server/page-speech/router.js';
import { pageSpeechCandidates, pageSpeechMessages, readPageSpeechSelection } from '../dist/server/page-speech/prompt.js';
import { streamPageSpeech } from '../dist/server/page-speech/synthesis.js';
import { readServerSentData } from '../dist/common/protocol/server-sent-data.js';
import { pageSpeechModel } from '../dist/front/model/pageSpeech.js';

const revision = 'a'.repeat(64);
const changed = 'b'.repeat(64);
const input = { folder: 'Fixtures', filename: 'Speech fixture.pdf', pageIndex: 0, revision };
const original = 'Running title\n\na) b) c)\n그림 10.12 업샘플링 설명.\n캡션의 다음 줄.\n\n입력을 더한다(그림 10.13a). 합을 구한다（설명 (중첩)）.\n\n| 이름 | 값 |';
const candidates = ['Running title', '입력을 더한다.', '합을 구한다.'];
const sentences = candidates.slice(1);

test('narration candidates omit figure labels, wrapped captions, tables and nested asides', () => {
  assert.deepEqual(pageSpeechCandidates(original), candidates);
  assert.deepEqual(readPageSpeechSelection('{"sentences":[2,3]}', candidates), sentences);
  for (const bad of ['{"sentences":["입력을 더한다."]}', '{"sentences":[3,2]}', '{"sentences":[2,2]}', '{"sentences":[8]}']) {
    assert.throws(() => readPageSpeechSelection(bad, candidates), /sentence IDs/);
  }
  const body = 'Figure 2 shows  why it works. 원래 표기와 오탈쟈도 그대로다!\n그림 10.13 에서 보이는 수치다.';
  const literal = ['Figure 2 shows  why it works.', '원래 표기와 오탈쟈도 그대로다!', '그림 10.13 에서 보이는 수치다.'];
  assert.deepEqual(pageSpeechCandidates(body), literal);
  assert.deepEqual(readPageSpeechSelection('{"sentences":[1,2,3]}', literal), literal);
  assert.match(pageSpeechMessages(literal)[0].content, /Do not summarize, rewrite/);
  assert.match(pageSpeechMessages(literal)[0].content, /When unsure, keep the candidate/);
});

test('the script endpoint caches only the selected sentences and TTS receives exactly those sentences', { timeout: 8000 }, async (t) => {
  const calls = [];
  const cache = new Map();
  let page = { revision, text: original, source: 'vision' };
  let answer = '{"sentences":[2,3]}';
  let modelAvailable = true;
  const app = express();
  app.use(express.json());
  app.use('/speech', createPageSpeechRouter({
    getCachedPage: async () => page,
    getPageSpeechScript: async (_folder, _file, _index, rev) =>
      page.revision === rev ? cache.get(rev) ?? { sentences: null, scriptRevision: null } : null,
    savePageSpeechScript: async (_folder, _file, _index, rev, expected, selected) => {
      if (page.revision !== rev || expected !== (cache.get(rev)?.scriptRevision ?? null)) return null;
      const stored = { sentences: selected, scriptRevision: randomUUID() };
      cache.set(rev, stored);
      return stored;
    },
  }, {
    resolveModel: async () => modelAvailable ? { baseUrl: 'http://fixture/v1', model: 'selector' } : null,
    resolveSpeech: async () => ({ baseUrl: 'http://fixture/v1/', model: 'voice', voice: 'sample' }),
    request: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      if (url.endsWith('/chat/completions')) {
        assert.deepEqual(JSON.parse(body.messages[1].content), candidates.map((candidate, index) => [index + 1, candidate]));
        return Response.json({ choices: [{ message: { content: answer } }] });
      }
      return new Response(new Uint8Array([32, 56]), { headers: { 'content-type': 'audio/mpeg' } });
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const post = (path, body = input, method = 'POST') => fetch(`http://127.0.0.1:${server.address().port}/speech${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.deepEqual(await (await post('/script/status')).json(), { sentences: null, scriptRevision: null });
  assert.deepEqual(calls, []);
  const fresh = await (await post('/script')).json();
  assert.deepEqual(fresh, { sentences, scriptRevision: cache.get(revision).scriptRevision, cached: false });
  modelAvailable = false;
  assert.deepEqual(await (await post('/script')).json(), { ...fresh, cached: true });
  const response = await post('', { ...input, details: true });
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  const events = [];
  for await (const data of readServerSentData(response.body)) events.push(JSON.parse(data));
  assert.deepEqual(events.map(({ type }) => type), ['script', 'audio', 'chunk', 'audio', 'chunk', 'done']);
  assert.deepEqual(events[0].script, { ...fresh, cached: true });
  assert.deepEqual(calls.slice(1).map(({ body }) => body.input), sentences);
  assert.ok(calls.slice(1).every(({ body }) => !Object.hasOwn(body, 'priority')));

  const editedText = '내 문장 (괄호도 유지한다).\n직접 넣은  공백도 남긴다!';
  const edited = await (await post('/script', { ...input, scriptRevision: fresh.scriptRevision, text: editedText }, 'PUT')).json();
  assert.deepEqual(edited.sentences, editedText.split('\n'));
  assert.notEqual(edited.scriptRevision, fresh.scriptRevision);
  assert.deepEqual(await (await post('/script/status')).json(), edited);
  await (await post('', { ...input, details: true })).text();
  assert.deepEqual(calls.slice(3).map(({ body }) => body.input), edited.sentences);
  assert.equal((await post('/script', { ...input, scriptRevision: fresh.scriptRevision }, 'DELETE')).status, 409);
  const deleted = await (await post('/script', { ...input, scriptRevision: edited.scriptRevision }, 'DELETE')).json();
  assert.equal(deleted.sentences, null);
  assert.deepEqual(await (await post('/script/status')).json(), deleted);
  assert.equal((await post('/script')).status, 503);
  assert.equal(calls.length, 5);

  page = { ...page, revision: changed };
  assert.equal((await post('')).status, 409);
  modelAvailable = true;
  answer = '{"sentences":[3,2]}';
  assert.deepEqual(await (await post('/script', { ...input, revision: changed })).json(), { code: 'extraction_failed' });
  assert.equal(cache.has(changed), false);
  assert.equal(calls.length, 6);
});

test('one opening sentence starts first, a three-request window streams ordered audio and cancels siblings', { timeout: 6000 }, async () => {
  const words = ['First.', 'Second.', 'Third.', 'Fourth.', 'Fifth.'];
  const endpoint = { baseUrl: 'http://fixture/v1', model: 'qwen3-tts-1.7b-base', voice: 'sample' };
  const requests = new Map();
  const signals = [];
  const request = async (_url, init) => {
    signals.push(init.signal);
    const body = JSON.parse(init.body);
    const { input } = body;
    if (input === words[0]) assert.equal(body.priority, 'first_audio');
    else assert.ok(!Object.hasOwn(body, 'priority'));
    return new Response(new ReadableStream({
      start(controller) {
        requests.set(input, controller);
        init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true });
      },
    }), { headers: { 'content-type': 'audio/mpeg' } });
  };
  const send = (index, close = true) => {
    const stream = requests.get(words[index]);
    stream.enqueue(new Uint8Array([index + 1]));
    if (close) stream.close();
  };
  const turn = () => new Promise(setImmediate);
  const bytes = [];
  const boundaries = [];
  const result = streamPageSpeech(words, endpoint, request, new AbortController().signal,
    (chunk) => bytes.push(...chunk), () => boundaries.push(bytes.length));
  assert.deepEqual([...requests.keys()], words.slice(0, 1));
  while (requests.size < 3) await delay(10);
  assert.deepEqual([...requests.keys()], words.slice(0, 3));
  send(2);
  send(1);
  send(0, false);
  await turn();
  assert.deepEqual(bytes, [1]);
  requests.get(words[0]).close();
  await turn();
  assert.deepEqual(bytes, [1, 2, 3]);
  send(4);
  send(3);
  await result;
  assert.deepEqual(bytes, [1, 2, 3, 4, 5]);
  assert.deepEqual(boundaries, [1, 2, 3, 4, 5]);

  requests.clear();
  const stop = new AbortController();
  const stopped = assert.rejects(streamPageSpeech(words, endpoint, request, stop.signal, () => {}), { name: 'AbortError' });
  while (requests.size < 3) await delay(10);
  stop.abort();
  await stopped;
  assert.ok(signals.slice(5).every((signal) => signal.aborted));

  requests.clear();
  const failed = assert.rejects(streamPageSpeech(words, endpoint, request, new AbortController().signal, () => {}), /Empty synthesis response/);
  while (requests.size < 3) await delay(10);
  requests.get(words[1]).close();
  await failed;
  assert.ok(signals.slice(8).every((signal) => signal.aborted));
});

test('the browser model plays the first received sentence while the page is still streaming', { timeout: 5000 }, async (t) => {
  let source;
  let audio;
  const appends = [];
  globalThis.MediaSource = class extends EventTarget {
    static isTypeSupported() { return true; }
    readyState = 'closed';
    addSourceBuffer() {
      const buffer = new EventTarget();
      buffer.buffered = { length: 0 };
      buffer.appendBuffer = (chunk) => {
        appends.push([...chunk]);
        if (appends.length === 2) buffer.buffered = { length: 1, start: () => 0, end: () => 0.4 };
        queueMicrotask(() => buffer.dispatchEvent(new Event('updateend')));
      };
      return buffer;
    }
    endOfStream() {}
  };
  globalThis.Audio = class {
    currentTime = 1;
    paused = true;
    constructor() {
      audio = this;
      queueMicrotask(() => { source.readyState = 'open'; source.dispatchEvent(new Event('sourceopen')); });
    }
    async play() { this.paused = false; }
    pause() { this.paused = true; }
    removeAttribute() {}
    load() {}
  };
  t.after(() => { pageSpeechModel.reset(); delete globalThis.Audio; delete globalThis.MediaSource; });
  t.mock.method(URL, 'createObjectURL', (media) => { source = media; return 'blob:test'; });
  t.mock.method(URL, 'revokeObjectURL', () => {});
  const encode = new TextEncoder();
  let body;
  let signal;
  t.mock.method(globalThis, 'fetch', (_url, init) => {
    signal = init.signal;
    return new Response(new ReadableStream({ start(controller) {
      body = controller;
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
    } }), { headers: { 'content-type': 'text/event-stream' } });
  });
  const send = (event) => body.enqueue(encode.encode(`data: ${JSON.stringify(event)}\n\n`));
  const turn = () => new Promise(setImmediate);
  const loading = pageSpeechModel.start(input);
  const script = { sentences, scriptRevision: randomUUID(), cached: true };
  send({ type: 'script', script });
  send({ type: 'audio', data: 'IDg=' });
  await turn();
  assert.equal(pageSpeechModel.state.status, 'preparing');
  send({ type: 'audio', data: 'QUJD' });
  await turn();
  assert.deepEqual(pageSpeechModel.script, script);
  assert.deepEqual(appends, [[32, 56], [65, 66, 67]]);
  assert.equal(pageSpeechModel.state.status, 'playing');
  assert.equal(pageSpeechModel.receivingAudio, true);
  send({ type: 'chunk' });
  await turn();
  audio.onwaiting();
  assert.equal(pageSpeechModel.state.status, 'preparing');
  send({ type: 'chunk' });
  await turn();
  assert.equal(pageSpeechModel.state.status, 'preparing');
  send({ type: 'chunk' });
  await turn();
  assert.equal(pageSpeechModel.state.status, 'playing');
  pageSpeechModel.stop();
  await loading;
  assert.equal(signal.aborted, true);
  assert.equal(pageSpeechModel.state.status, 'idle');
});
