import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createPageSpeechRouter } from '../dist/server/page-speech/router.js';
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

test('page speech plays before synthesis finishes and stops an unfinished stream', { timeout: 5_000 }, async (t) => {
  const appended = [];
  const buffer = new EventTarget();
  let ended = false;
  buffer.appendBuffer = (chunk) => {
    appended.push([...chunk]);
    queueMicrotask(() => buffer.dispatchEvent(new Event('updateend')));
  };
  let media;
  class TestMediaSource extends EventTarget {
    static isTypeSupported(type) { return type === 'audio/mpeg'; }
    readyState = 'closed';
    addSourceBuffer() { return buffer; }
    endOfStream() { ended = true; }
  }
  class TestAudio {
    currentTime = 1;
    constructor() {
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
        send({ type: 'audio', data: 'IDg=' });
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

  const firstPlayback = playing();
  const finished = pageSpeechModel.start(input);
  await firstPlayback;
  assert.deepEqual(appended, [[32, 56]]);
  assert.equal(ended, false);
  assert.equal(pageSpeechModel.receivingAudio, true);
  pageSpeechModel.pause();
  assert.equal(pageSpeechModel.state.status, 'paused');
  send({ type: 'audio', data: 'AQI=' });
  send({ type: 'done' });
  close();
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
  await nextPlayback;
  pageSpeechModel.stop();
  await interrupted;
  assert.equal(signal.aborted, true);
  assert.equal(revoke.mock.callCount(), 2);
  assert.equal(pageSpeechModel.state.status, 'idle');
});
