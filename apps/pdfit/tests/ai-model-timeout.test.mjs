import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import express from 'express';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Agent, fetch as undiciFetch } from 'undici';
import { buildOutlineFromSavedOcr } from '../../../packages/pdfit/dist/server/book-bot/outlineOcr.js';
import { EmbeddingClient } from '../../../packages/pdfit/dist/server/embedding/client.js';
import { AiModelQueue } from '../../../packages/pdfit/dist/server/services/aiModelQueue.js';
import { createVisionBackoff, recognizeImageText } from '../../../packages/pdfit/dist/server/ocr/visionOcr.js';
import { createOpenAiCompatibleTagSuggestionProvider, createTagSuggestionProviderFromEnvironment } from '../../../packages/pdfit/dist/server/services/tagSuggestion.js';
import { AI_MODEL_PRIORITY, AiModelRequestError, streamAiCompletion } from '../../../packages/pdfit/dist/server/services/aiModelRequest.js';
import { fetchAiModel } from '../dist/server/services/aiModelFetch.js';
import { translateDisplayTexts } from '../dist/server/services/displayTranslation.js';

const completion = (content) => Response.json({ choices: [{ message: { content } }] });

test('default roles have independent queues at the same URL and apply a lowered limit to waiting requests', async () => {
  const llm = new AiModelQueue(2);
  const ocr = new AiModelQueue(1);
  const started = [];
  const releases = new Map();
  const request = async (_url, init) => {
    const [{ content }] = JSON.parse(init.body).messages;
    started.push(content);
    await new Promise((resolve) => releases.set(content, resolve));
    return completion(content);
  };
  function call(requestQueue, content, signal) {
    return streamAiCompletion('http://same.test/v1/chat/completions', {
      model: 'same-model', messages: [{ role: 'user', content }],
    }, { request, requestQueue, signal, timeoutMs: 5000 });
  }
  const abort = new AbortController();
  const calls = [call(llm, 'llm-1'), call(llm, 'llm-2'), call(llm, 'llm-3'), call(ocr, 'ocr-1')];
  const cancelled = assert.rejects(call(ocr, 'ocr-cancelled', abort.signal), { name: 'AbortError' });
  abort.abort();
  assert.deepEqual(started, ['llm-1', 'llm-2', 'ocr-1']);
  llm.setLimit(1);
  releases.get('llm-2')();
  await calls[1];
  await new Promise(setImmediate);
  assert.equal(releases.has('llm-3'), false);
  llm.setLimit(2);
  assert.equal(releases.has('llm-3'), true);
  for (const key of ['llm-1', 'llm-3', 'ocr-1']) releases.get(key)();
  await cancelled;
  assert.deepEqual(await Promise.all(calls), ['llm-1', 'llm-2', 'llm-3', 'ocr-1']);
});

test('OCR outline generation links printed contents to PDF positions and keeps unresolved rows unlinked', async () => {
  const pages = [
    { page: 3, text: '목차\nGetting started ... 1\nCore ideas ... 2\nNext steps ... 7' },
    { page: 6, text: 'Getting started\n1' },
    { page: 7, text: 'Core ideas\n2' },
  ];
  const store = { pages: async () => pages };
  const result = await buildOutlineFromSavedOcr({ folder: 'Fixture', filename: 'Manual.pdf' }, 'Manual', 12, store);
  assert.equal(result.source, 'printed_contents');
  assert.deepEqual(result.entries.map(({ title, page }) => [title, page]), [
    ['Getting started', 6], ['Core ideas', 7], ['Next steps', null],
  ]);
});

const delta = (content) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\r\n\r\n`;

const stop = `data: ${JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop' }] })}\r\n\r\ndata: [DONE]\r\n\r\n`;

function streamReply(...pieces) {
  return new Response(pieces.map(delta).join('') + stop, { headers: { 'content-type': 'text/event-stream' } });
}

test('model replies distinguish an unloaded model, a rejected request, and a dropped connection', async () => {
  const endpoint = 'https://model-failure.test/v1/chat/completions';
  const original = 'response text that must not be exposed';
  const reply = (error, status, backend) => async () => Response.json({ error }, {
    status,
    headers: { 'x-apibond-backend': backend },
  });
  await assert.rejects(streamAiCompletion(endpoint, {}, {
    request: reply({ message: `Invalid model identifier. No matching loaded model. ${original}` }, 400, 'qwen-tuf'),
    onHttpStatus: (status, backend) => assert.deepEqual([status, backend], [400, 'qwen-tuf']),
  }), { name: 'AiModelRequestError', failureKind: 'model-unavailable', httpStatus: 400, code: 'MODEL_UNAVAILABLE',
    backend: 'qwen-tuf', message: 'AI model request failed (400).' });
  await assert.rejects(streamAiCompletion(endpoint, {}, {
    request: reply({ message: `Bad image format. ${original}` }, 400, 'bad backend header'),
  }), { failureKind: 'request-invalid', httpStatus: 400, code: 'REQUEST_INVALID', backend: undefined,
    message: 'AI model request failed (400).' });
  await assert.rejects(streamAiCompletion(endpoint, {}, {
    request: reply({ message: 'Unclassified bad request' }, 400, 'qwen-tuf'),
  }), { failureKind: 'upstream-error', httpStatus: 400, code: 'UPSTREAM_HTTP', backend: 'qwen-tuf' });
  await assert.rejects(streamAiCompletion(endpoint, {}, {
    request: async () => new Response(`data: ${JSON.stringify({ error: { message: 'LM Link connection closed: connector_closed' } })}\n\n`, {
      headers: { 'content-type': 'text/event-stream', 'x-apibond-backend': 'qwen-28' },
    }),
  }), { failureKind: 'transient-transport', httpStatus: 200, code: 'STREAM_INTERRUPTED', backend: 'qwen-28' });
  const cause = Object.assign(new Error('closed'), { code: 'UND_ERR_SOCKET' });
  await assert.rejects(streamAiCompletion(endpoint, {}, {
    request: async () => { throw new TypeError('fetch failed', { cause }); },
  }), { failureKind: 'transient-transport', code: 'UND_ERR_SOCKET', cause });
});

test('only a quota refusal carries the provider reason, bounded and from JSON alone', async () => {
  const endpoint = 'https://model-quota.test/v1/chat/completions';
  const failure = response => streamAiCompletion(endpoint, {}, { request: async () => response }).then(assert.fail, error => error);
  const daily = await failure(Response.json({ error: { message: 'Rate limit exceeded: free-models-per-day.\n' } }, { status: 429 }));
  assert.deepEqual([daily.httpStatus, daily.code, daily.providerDetail], [429, 'UPSTREAM_HTTP', 'Rate limit exceeded: free-models-per-day.']);
  assert.equal((await failure(Response.json({ error: { message: 'x'.repeat(2000) } }, { status: 402 }))).providerDetail.length, 240);
  assert.equal((await failure(new Response('<html>slow down</html>', { status: 429 }))).providerDetail, undefined);
  assert.equal((await failure(Response.json({ error: { message: 'Incorrect API key sk-abc' } }, { status: 401 }))).providerDetail, undefined);
});

test('OCR shares provider backoff and cancellation releases a waiting page immediately', async () => {
  const backoff = createVisionBackoff();
  const server = { baseUrl: 'https://vision-backoff.test/v1', model: 'vision' };
  const route = backoff(server);
  const error = new AiModelRequestError('model-unavailable', 'fixture');
  const firstStarted = performance.now();
  route.settled(firstStarted, error);
  route.settled(firstStarted, error);
  assert.equal(backoff({ ...server }), route);

  const canceled = new AbortController();
  const firstWait = route.wait(canceled.signal, (ms) => {
    assert.ok(ms > 0 && ms <= 1_000);
    canceled.abort(new Error('scan canceled'));
  });
  await assert.rejects(firstWait, (reason) => reason === canceled.signal.reason);
  await route.wait(undefined, () => {});

  route.settled(performance.now(), error);
  const retry = new AbortController();
  await assert.rejects(route.wait(retry.signal, (ms) => {
    assert.ok(ms > 1_000 && ms <= 2_000);
    retry.abort(new Error('retry canceled'));
  }), (reason) => reason === retry.signal.reason);

  const independent = backoff({ ...server, headers: { 'X-ApiBond-Backend': 'qwen-tuf' } });
  assert.notEqual(independent, route);
  await independent.wait(undefined, () => assert.fail('Another OCR route must not inherit the pause'));
});

const modelReply = (...pieces) => async (_url, init) => {
  assert.equal(JSON.parse(init.body).stream, true);
  return streamReply(...pieces);
};

test('Free AI features use the role deadline and fall back to 20 minutes', async (t) => {
  const defaultTimeout = AbortSignal.timeout;
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    deadlines.push(ms);
    return defaultTimeout(ms);
  });
  const timeoutMs = 45 * 60_000;
  const server = { baseUrl: 'http://127.0.0.1/v1', model: 'fixture', timeoutMs };
  const image = { bytes: Buffer.from('image'), type: 'image/jpeg' };
  const readText = await recognizeImageText(server, image, modelReply('OCR ', 'text'));
  assert.equal(readText, 'OCR text');

  const translator = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (JSON.parse(Buffer.concat(chunks)).stream !== true) { response.writeHead(400).end(); return; }
    response.setHeader('content-type', 'text/event-stream');
    response.write(delta('["Trans'));
    response.end(delta('lated"]') + stop);
  });
  translator.listen(0, '127.0.0.1');
  await once(translator, 'listening');
  try {
    const url = `http://127.0.0.1:${translator.address().port}/v1`;
    assert.deepEqual(await translateDisplayTexts({ url, models: { llm: server.model }, timeoutMs }, ['Example'], 'en'), ['Translated']);
  } finally {
    translator.closeAllConnections();
    await new Promise((resolve) => translator.close(resolve));
  }

  const environment = { SERVICE_AI_BASE_URL: server.baseUrl, SERVICE_AI_MODEL: server.model, SERVICE_AI_API_KEY: 'fixture-key' };
  for (const config of [environment, {}]) {
    const suggest = createTagSuggestionProviderFromEnvironment(config, async () => new Response(null, { status: 404 }), {
      requestAi: modelReply('["프로', '그래밍"]'), resolveAiServer: async () => server, environmentTimeoutMs: async () => 420_000,
    });
    assert.deepEqual(await suggest({ title: 'Fixture', availableTags: [], currentTags: [] }), ['프로그래밍']);
  }
  assert.equal(await recognizeImageText({ ...server, timeoutMs: undefined }, image, modelReply('Default')), 'Default');
  const modelDeadlines = deadlines.filter((ms) => ms > 10_000);
  assert.deepEqual(modelDeadlines.map((ms) => Math.ceil(ms / 1_000)), [2700, 2700, 420, 2700, 1200]);
  assert.equal(modelDeadlines[0], timeoutMs);
});

test('stream decoder handles split UTF-8 and rejects incomplete or filtered completions', async () => {
  const signal = AbortSignal.timeout(5000);
  const observed = [];
  const requestFor = (raw) => async () => new Response(new ReadableStream({
    start(controller) {
      for (const byte of Buffer.from(raw)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  const result = await streamAiCompletion('http://fixture', {}, {
    signal, request: requestFor(': heartbeat\r\n\r\n' + delta('한글') + delta(' 😀') + stop), onDelta: (text) => observed.push(text),
  });
  assert.equal(result, '한글 😀');
  assert.deepEqual(observed, ['한글', ' 😀']);
  await assert.rejects(streamAiCompletion('http://fixture', {}, {
    signal, request: requestFor(delta('Partial answer')),
  }), /ended before completion/);
  await assert.rejects(streamAiCompletion('http://fixture', {}, {
    signal, request: requestFor(delta('Partial answer') + 'data: {"choices":[{"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'),
  }), /did not finish normally/);
  assert.equal(await streamAiCompletion('http://fixture', {}, { signal, request: async () => completion('JSON fallback') }), 'JSON fallback');
});

const botBook = { folder: 'Test', filename: 'Fixture.pdf' };

test('a queued embedding starts its deadline when the shared worker takes it', async (t) => {
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => { deadlines.push(ms); return new AbortController().signal; });
  const release = Promise.withResolvers();
  let requests = 0;
  const client = new EmbeddingClient(async () => {
    if (++requests === 1) await release.promise;
    return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
  });
  const endpoint = { baseUrl: 'http://embedding.test/v1', headers: {}, timeoutMs: 120_000,
    model: { name: 'fixture', dimensions: 2, indexDimensions: 2, embeddingConcurrency: 2 } };
  const phases = [];
  const background = client.embed(endpoint, ['Indexing'], true);
  const foreground = client.embed(endpoint, ['Search query'], false, undefined, (phase) => phases.push(phase));
  assert.deepEqual(phases, ['queued']);
  assert.deepEqual(deadlines, [120_000]);
  release.resolve();
  await Promise.all([background, foreground]);
  assert.deepEqual(phases, ['queued', 'running']);
  assert.deepEqual(deadlines, [120_000, 120_000]);
});

test('chat and tags overtake waiting scan pages without interrupting occupied model slots', async (t) => {
  const defaultTimeout = AbortSignal.timeout;
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    deadlines.push(ms);
    return defaultTimeout(ms);
  });
  const upstream = { baseUrl: 'http://queue.test/v1', ocrConcurrency: 2 };
  const image = { bytes: Buffer.from('image'), type: 'image/jpeg' };
  const left = Promise.withResolvers();
  const right = Promise.withResolvers();
  const chatQueued = Promise.withResolvers();
  const tagResponse = Promise.withResolvers();
  const order = [];
  const phases = { chat: [], tags: [] };
  const request = (label, reply) => async (_url, init) => {
    order.push(label);
    assert.equal(init.signal.aborted, false);
    return completion(await reply);
  };
  const first = recognizeImageText({ ...upstream, model: 'vision' }, image, request('scan A', left.promise));
  const second = recognizeImageText({ ...upstream, model: 'vision' }, image, request('scan B', right.promise));
  const next = recognizeImageText({ ...upstream, model: 'vision' }, image, request('next scan', 'text'));
  const cancel = new AbortController();
  const cancelled = recognizeImageText({ ...upstream, model: 'vision' }, image, request('cancelled scan', 'text'), undefined, undefined, cancel.signal);
  cancel.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  const chat = streamAiCompletion('http://queue.test/v1/chat/completions', { model: 'chat', messages: [] }, {
    request: request('chat', 'Answer'), priority: AI_MODEL_PRIORITY.foreground, concurrency: upstream.ocrConcurrency,
    onQueued: () => { phases.chat.push('queued'); chatQueued.resolve(); },
  });
  await chatQueued.promise;
  const suggest = createOpenAiCompatibleTagSuggestionProvider({ ...upstream, model: 'tag', timeoutMs: 15 }, request('tags', tagResponse.promise));
  const tags = suggest({ title: 'Fixture', availableTags: [], currentTags: [], onModelProgress: (phase) => phases.tags.push(phase) });

  try {
    await delay(45);
    assert.deepEqual(order, ['scan A', 'scan B']);
    assert.deepEqual(deadlines, [1_200_000, 1_200_000]);
    assert.deepEqual(phases, { chat: ['queued'], tags: ['queued'] });
    left.resolve('page A');
    tagResponse.resolve('["프로그래밍"]');
    assert.equal(await chat, 'Answer');
    assert.deepEqual(await tags, ['프로그래밍']);
    assert.equal(await next, 'text');
    assert.deepEqual(order, ['scan A', 'scan B', 'chat', 'tags', 'next scan']);
    assert.deepEqual(phases, { chat: ['queued'], tags: ['queued', 'running'] });
    assert.deepEqual(deadlines, [1_200_000, 1_200_000, 1_200_000, 15, 1_200_000]);
  } finally {
    left.resolve('page A');
    right.resolve('page B');
    tagResponse.resolve('["프로그래밍"]');
    await Promise.allSettled([first, second, next, chat, tags]);
  }
});

test('the AI transport waits for delayed headers and body and respects cancellation', async () => {
  const short = new Agent({ headersTimeout: 25, bodyTimeout: 25 });
  const server = createServer((_request, response) => {
    setTimeout(() => {
      if (response.destroyed) return;
      response.write('slow ');
      setTimeout(() => { if (!response.destroyed) response.end('reply'); }, 1_200);
    }, 1_200);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    await assert.rejects(undiciFetch(url, { dispatcher: short }), (error) => error.cause?.code === 'UND_ERR_HEADERS_TIMEOUT');
    const response = await fetchAiModel(url);
    assert.equal(await response.text(), 'slow reply');
    await assert.rejects(fetchAiModel(url, { signal: AbortSignal.timeout(40) }), { name: 'TimeoutError' });
    const abort = new AbortController();
    const partial = await fetchAiModel(url, { signal: abort.signal });
    const body = partial.text();
    abort.abort(new DOMException('Test deadline elapsed.', 'TimeoutError'));
    await assert.rejects(body, { name: 'TimeoutError' });
  } finally {
    await short.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
