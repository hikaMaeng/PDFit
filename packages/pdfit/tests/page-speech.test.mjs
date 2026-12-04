import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createPageSpeechRouter } from '../dist/server/page-speech/router.js';
import { streamPageSpeech } from '../dist/server/page-speech/synthesis.js';
import { readServerSentData } from '../dist/common/protocol/server-sent-data.js';
import { pageSpeechModel } from '../dist/front/model/pageSpeech.js';

async function events(response) {
  const result = [];
  for await (const data of readServerSentData(response.body)) result.push(JSON.parse(data));
  return result;
}

const revision = 'a'.repeat(64);
const input = { folder: 'Fixtures', filename: 'Speech fixture.pdf', pageIndex: 0, revision };
const prose = '본문을 소리 내어 읽습니다.';
const cached = { revision, text: `12\n## 실험 결과\n본문을 소리 내어 읽습\n니다.\n| 이름 | 값 |\n그림 1. 캡션`, source: 'vision' };

test('page speech synthesizes the selected text, rejects stale data and cancels on disconnect', { timeout: 10_000 }, async (t) => {
  const calls = [];
  let selected = `## 실험 결과\n${prose}`;
  let page = cached;
  let changeDuringExtraction = false;
  let heldExtraction;
  const app = express();
  app.use(express.json());
  app.use('/api/ocr/page/speech', createPageSpeechRouter({
    getCachedPage: async () => page,
  }, {
    resolveModel: async () => ({ baseUrl: 'http://mock/v1', model: 'extractor' }),
    resolveSpeech: async () => ({ baseUrl: 'http://mock/v1/', model: 'qwen3-tts-1.7b-base', voice: 'fixture' }),
    request: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      if (url.endsWith('/chat/completions')) {
        assert.equal(JSON.parse(body.messages[1].content), page.text);
        if (heldExtraction) {
          const { started, stopped } = heldExtraction;
          return new Promise((_, reject) => {
            init.signal.addEventListener('abort', () => { stopped(); reject(init.signal.reason); }, { once: true });
            started();
          });
        }
        if (changeDuringExtraction) page = { ...page, revision: 'b'.repeat(64) };
        return Response.json({ choices: [{ message: { content: JSON.stringify({ text: selected }) } }] });
      }
      return new Response(new Uint8Array([32, 56]), { headers: { 'content-type': 'audio/mpeg' } });
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const post = (body = input, signal) => fetch(`http://127.0.0.1:${server.address().port}/api/ocr/page/speech`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  let response = await post();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type')?.split(';')[0], 'text/event-stream');
  assert.equal(response.headers.get('cache-control'), 'no-store, no-transform');
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  assert.deepEqual(await events(response), [{ type: 'audio', data: Buffer.from([32, 56]).toString('base64') }, { type: 'done' }]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { url: 'http://mock/v1/audio/speech',
    body: { model: 'qwen3-tts-1.7b-base', voice: 'fixture', input: `실험 결과\n${prose}`, response_format: 'mp3' } });

  for (const [body, selection, status, code, requests] of [
    [{ ...input, filename: '../Speech fixture.pdf' }, prose, 400, 'invalid', 0],
    [{ ...input, revision: 'b'.repeat(64) }, prose, 409, 'changed', 0],
    [input, '', 200, 'no_text', 1],
    [input, '모델이 새로 지어낸 문장.', 200, 'extraction_failed', 1],
  ]) {
    calls.length = 0;
    selected = selection;
    response = await post(body);
    assert.equal(response.status, status);
    if (status === 200) assert.deepEqual(await events(response), [{ type: 'error', code }]);
    else assert.deepEqual(await response.json(), { code });
    assert.equal(calls.length, requests);
  }
  calls.length = 0;
  selected = prose;
  changeDuringExtraction = true;
  response = await post();
  assert.deepEqual(await events(response), [{ type: 'error', code: 'changed' }]);
  assert.equal(calls.length, 1);

  page = cached;
  calls.length = 0;
  const started = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  heldExtraction = { started: started.resolve, stopped: stopped.resolve };
  const controller = new AbortController();
  await post(input, controller.signal);
  await started.promise;
  controller.abort();
  await stopped.promise;
  assert.equal(calls.length, 1);
});

test('page speech starts up to four requests and streams their audio in text order', { timeout: 5_000 }, async () => {
  const paragraphs = ['First. Second.', 'Third. Fourth.', 'Fifth. Sixth.', 'Seventh. Eighth. Ninth.'];
  const speech = { baseUrl: 'http://mock/v1', model: 'fixture', voice: 'sample' };
  const controllers = new Map();
  const received = [];
  const signals = [];
  const request = async (_url, init) => {
    const { input } = JSON.parse(init.body);
    assert.deepEqual(JSON.parse(init.body), { model: speech.model, voice: speech.voice, input, response_format: 'mp3' });
    signals.push(init.signal);
    return new Response(new ReadableStream({
      start(controller) {
        controllers.set(input, controller);
        init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true });
      },
    }), { headers: { 'content-type': 'audio/mpeg' } });
  };
  const send = (index, byte, close = true) => {
    const controller = controllers.get(paragraphs[index]);
    controller.enqueue(new Uint8Array([byte]));
    if (close) controller.close();
  };
  const turn = () => new Promise(setImmediate);

  const streaming = streamPageSpeech(paragraphs.join(' '), speech, request, new AbortController().signal,
    (chunk) => received.push(...chunk));
  assert.deepEqual([...controllers.keys()], paragraphs);
  send(3, 4);
  send(1, 2);
  await turn();
  assert.deepEqual(received, []);
  send(0, 1, false);
  await turn();
  assert.deepEqual(received, [1]);
  controllers.get(paragraphs[0]).close();
  await turn();
  assert.deepEqual(received, [1, 2]);
  send(2, 3);
  await streaming;
  assert.deepEqual(received, [1, 2, 3, 4]);
  assert.ok(signals.every((signal) => !signal.aborted));

  const interruptedClient = new AbortController();
  const interrupted = streamPageSpeech(paragraphs.join(' '), speech, request, interruptedClient.signal,
    () => assert.fail('An interrupted page must not emit audio'));
  const stopped = assert.rejects(interrupted, { name: 'AbortError' });
  interruptedClient.abort();
  await stopped;
  assert.ok(signals.slice(4).every((signal) => signal.aborted));

  const failed = streamPageSpeech(paragraphs.join(' '), speech, request, new AbortController().signal,
    () => assert.fail('A failed page must not emit audio'));
  const rejected = assert.rejects(failed, /Empty synthesis response/);
  controllers.get(paragraphs[1]).close();
  await rejected;
  assert.ok(signals.slice(8).every((signal) => signal.aborted));
});

test('page speech buffers slow audio, streams fast audio, and stops unfinished requests', { timeout: 5_000 }, async (t) => {
  const appended = [];
  const buffer = new EventTarget();
  let ended = false;
  let buffered = 0;
  let chunkSeconds = 0;
  let now = 0;
  let nextAppend;
  t.mock.method(performance, 'now', () => now);
  buffer.buffered = { length: 1, start: () => 0, end: () => buffered };
  buffer.appendBuffer = (chunk) => {
    appended.push([...chunk]);
    buffered += chunkSeconds;
    queueMicrotask(() => {
      buffer.dispatchEvent(new Event('updateend'));
      setImmediate(nextAppend.resolve);
    });
  };
  let media, audio;
  class TestMediaSource extends EventTarget {
    static isTypeSupported(type) { return type === 'audio/mpeg'; }
    readyState = 'closed';
    addSourceBuffer() { return buffer; }
    endOfStream() { ended = true; }
  }
  class TestAudio {
    currentTime = 1;
    constructor() {
      audio = this;
      queueMicrotask(() => {
        media.readyState = 'open';
        media.dispatchEvent(new Event('sourceopen'));
      });
    }
    async play() {}
    pause() {}
    removeAttribute() {}
    load() {}
  }
  globalThis.MediaSource = TestMediaSource;
  globalThis.Audio = TestAudio;
  t.after(() => {
    pageSpeechModel.reset();
    delete globalThis.MediaSource;
    delete globalThis.Audio;
  });
  t.mock.method(URL, 'createObjectURL', (source) => { media = source; return 'blob:test'; });
  const revoke = t.mock.method(URL, 'revokeObjectURL', () => {});
  const encode = new TextEncoder();
  let send, close, signal;
  t.mock.method(globalThis, 'fetch', (_url, init) => {
    signal = init.signal;
    return new Response(new ReadableStream({
      start(controller) {
        send = (event) => controller.enqueue(encode.encode(`data: ${JSON.stringify(event)}\n\n`));
        close = () => controller.close();
        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        buffered = 0;
      },
    }), { headers: { 'content-type': 'text/event-stream' } });
  });
  const playing = () => new Promise((resolve) => {
    const unsubscribe = pageSpeechModel.subscribe(() => {
      if (pageSpeechModel.state.status !== 'playing') return;
      unsubscribe();
      resolve();
    });
    t.after(unsubscribe);
  });
  const append = async (data, at, seconds) => {
    now = at;
    chunkSeconds = seconds;
    nextAppend = Promise.withResolvers();
    send({ type: 'audio', data });
    await nextAppend.promise;
  };
  const finish = () => { send({ type: 'done' }); close(); };

  const firstPlayback = playing();
  const finished = pageSpeechModel.start(input);
  await append('IDg=', 0, 3.5);
  assert.equal(pageSpeechModel.state.status, 'preparing');
  await append('AQI=', 2500, 6);
  await firstPlayback;
  assert.deepEqual(appended, [[32, 56], [1, 2]]);
  assert.equal(ended, false);
  assert.equal(pageSpeechModel.receivingAudio, true);
  pageSpeechModel.pause();
  assert.equal(pageSpeechModel.state.status, 'paused');
  finish();
  await finished;
  assert.deepEqual(appended, [[32, 56], [1, 2]]);
  assert.equal(ended, true);
  assert.equal(pageSpeechModel.state.status, 'paused');
  await pageSpeechModel.start(input);
  assert.equal(pageSpeechModel.state.status, 'playing');
  pageSpeechModel.stop();
  assert.equal(pageSpeechModel.state.status, 'ready');
  assert.equal(revoke.mock.callCount(), 0);
  pageSpeechModel.reset();

  const nextPlayback = playing();
  const interrupted = pageSpeechModel.start(input);
  await append('IDg=', 0, 3.5);
  await append('AQI=', 2500, 6);
  await nextPlayback;
  pageSpeechModel.stop();
  await interrupted;
  assert.equal(signal.aborted, true);
  assert.equal(revoke.mock.callCount(), 2);
  assert.equal(pageSpeechModel.state.status, 'idle');

  const slow = pageSpeechModel.start(input);
  await append('IDg=', 0, 3.5);
  await append('AQI=', 22_800, 6);
  assert.equal(pageSpeechModel.state.status, 'preparing');
  finish();
  await slow;
  assert.equal(pageSpeechModel.state.status, 'playing');
  pageSpeechModel.reset();

  const startsBeforeStall = playing();
  const stalled = pageSpeechModel.start(input);
  await append('IDg=', 0, 3.5);
  await append('AQI=', 2500, 6);
  await startsBeforeStall;
  audio.onwaiting();
  assert.equal(pageSpeechModel.state.status, 'preparing');
  await append('AwQ=', 15_000, 12);
  assert.equal(pageSpeechModel.state.status, 'preparing');
  finish();
  await stalled;
  assert.equal(pageSpeechModel.state.status, 'playing');
});
