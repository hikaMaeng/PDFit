import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { getEventListeners } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { recognizeImageText } from '../dist/server/ocr/visionOcr.js';
import { AiModelQueue } from '../dist/server/services/aiModelQueue.js';
import { streamAiChatCompletion, streamAiCompletion } from '../dist/server/services/aiModelRequest.js';

const url = 'http://example.test/v1/chat/completions';

test('model usage reports provider prefix cache counts without estimating missing statistics', async () => {
  const frames = [
    { choices: [{ delta: { content: 'Answer' }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 1234, completion_tokens: 56, total_tokens: 1290, prompt_tokens_details: { cached_tokens: 1024 } } },
  ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n';
  const usage = [];
  let relay;
  await streamAiChatCompletion(url, { stream_options: { include_usage: true } }, { request: async () => new Response(frames, { headers: { 'Content-Type': 'text/event-stream', 'X-Apibond-Session-Id': 'apibond-test-session' } }), onTokenUsage: value => usage.push(value), onRelaySession: value => { relay = value; } });
  assert.deepEqual(usage.at(-1), { promptTokens: 1234, cachedTokens: 1024, completionTokens: 56 });
  assert.equal(relay, 'apibond-test-session');
  const noCacheData = [];
  await streamAiChatCompletion(url, {}, { request: async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Answer' } }], usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 200 } } }), onTokenUsage: value => noCacheData.push(value) });
  assert.deepEqual(noCacheData, [{ promptTokens: 100 }]);
});

test('model transport rejects output token parameters before sending the request', async () => {
  const request = () => assert.fail('The model must not receive the request');
  await assert.rejects(streamAiCompletion(url, { max_tokens: 5000 }, { request }), { code: 'OUTPUT_TOKEN_PARAMETER' });
  await assert.rejects(streamAiChatCompletion(url, { generationConfig: { maxOutputTokens: 1024 } }, { request }),
    { code: 'OUTPUT_TOKEN_PARAMETER' });
  await assert.rejects(streamAiCompletion(url, { options: { num_predict: 500 } }, { request }),
    { code: 'OUTPUT_TOKEN_PARAMETER' });
  await assert.rejects(streamAiCompletion(url, { thinking: { budget_tokens: 500 } }, { request }),
    { code: 'OUTPUT_TOKEN_PARAMETER' });
});

test('model transport treats tool schemas and quoted text as request data', async () => {
  const tools = [{ type: 'function', function: { parameters: { properties: { max_tokens: { type: 'integer' } } } } }];
  const messages = [{ role: 'user', content: 'What is max_tokens?' }];
  const request = async (_url, { body }) => {
    assert.deepEqual(JSON.parse(body), { tools, messages, stream: true });
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'An output limit.' } }] });
  };
  assert.equal(await streamAiCompletion(url, { tools, messages }, { request }), 'An output limit.');
});

test('model transport and visual OCR read long answers and reasoning until completion', async () => {
  const part = 'A'.repeat(64 * 1024);
  const reasoning = 'R'.repeat(part.length);
  const frame = (delta, finish_reason) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`;
  const frames = Array(5).fill(frame({ reasoning_content: reasoning })).join('') +
    Array(5).fill(frame({ content: part })).join('') + frame({ content: ' END' }, 'stop') + 'data: [DONE]\n\n';
  const request = async () => new Response(frames, { headers: { 'Content-Type': 'text/event-stream' } });
  let reasoningLength = 0;
  const result = await streamAiCompletion(url, {}, { request, onReasoningDelta: text => { reasoningLength += text.length; } });
  assert.equal(reasoningLength, reasoning.length * 5);
  assert.equal(result, part.repeat(5) + ' END');
  assert.equal(await recognizeImageText({ baseUrl: 'http://example.test/v1', model: 'test' },
    { bytes: Buffer.from('image fixture'), type: 'image/png' }, request), result);
});

const sseHeaders = { 'Content-Type': 'text/event-stream' };
const encoder = new TextEncoder();
const mockCompletion = () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Next response.' } }] });
const sseCompletion = encoder.encode('data: {"choices":[{"delta":{"content":"First response."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');

test('the model deadline ends an open SSE body and advances the queue even when cancellation stalls', { timeout: 3000 }, async (t) => {
  const keepAlive = setTimeout(() => {}, 3000);
  t.after(() => clearTimeout(keepAlive));
  const queue = new AiModelQueue(1);
  const caller = new AbortController();
  const ready = Promise.withResolvers();
  const cancelled = [];
  let requestSignal;
  const request = async (_url, { signal }) => {
    requestSignal = signal;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n'));
      },
      cancel(reason) {
        cancelled.push(reason);
        return new Promise(() => {});
      },
    }), { headers: sseHeaders });
  };
  const first = streamAiCompletion(url, {}, {
    requestQueue: queue, request, signal: caller.signal, timeoutMs: 250, onDelta: ready.resolve,
  });
  const firstError = assert.rejects(first, error => error === requestSignal.reason && error.name === 'TimeoutError');
  assert.equal(await ready.promise, 'Partial');
  const second = streamAiCompletion(url, {}, { requestQueue: queue, request: async () => mockCompletion() });
  assert.equal(queue.waiting, 1);
  await firstError;
  assert.equal(await second, 'Next response.');
  assert.deepEqual(cancelled, [requestSignal.reason]);
  assert.equal(getEventListeners(requestSignal, 'abort').length, 0);
});

test('cancelling during SSE cleanup propagates the original reason and does not cancel the reader twice', { timeout: 3000 }, async () => {
  const queue = new AiModelQueue(1);
  const caller = new AbortController();
  const reason = new Error('Caller stopped');
  const cleaning = Promise.withResolvers();
  let cancellations = 0;
  let requestSignal;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(sseCompletion); },
    cancel() {
      cancellations++;
      cleaning.resolve();
      return new Promise(() => {});
    },
  });
  const first = streamAiCompletion(url, {}, {
    requestQueue: queue, signal: caller.signal,
    request: async (_url, { signal }) => {
      requestSignal = signal;
      return new Response(body, { headers: sseHeaders });
    },
  });
  const firstError = assert.rejects(first, error => error === reason);
  await cleaning.promise;
  caller.abort(reason);
  await firstError;
  assert.equal(cancellations, 1);
  assert.equal(body.locked, false);
  assert.equal(getEventListeners(requestSignal, 'abort').length, 0);
});

test('normal SSE cleanup holds the queue slot until the reader finishes cancelling', { timeout: 3000 }, async () => {
  const queue = new AiModelQueue(1);
  const cleaning = Promise.withResolvers();
  const cancellation = Promise.withResolvers();
  let requests = 0;
  const request = async () => {
    if (++requests > 1) return mockCompletion();
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(sseCompletion); },
      cancel() {
        cleaning.resolve();
        return cancellation.promise;
      },
    }), { headers: sseHeaders });
  };
  const first = streamAiCompletion(url, {}, { requestQueue: queue, request });
  const second = streamAiCompletion(url, {}, { requestQueue: queue, request });
  await cleaning.promise;
  assert.equal(queue.waiting, 1);
  assert.equal(requests, 1);
  cancellation.resolve();
  assert.deepEqual(await Promise.all([first, second]), ['First response.', 'Next response.']);
});

test('source verification rejects output token keys in all workspaces', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pdfit-llm-policy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../scripts/check-llm-request-parameters.mjs', import.meta.url));
  await writeFile(join(root, 'package.json'), JSON.stringify({ workspaces: ['apps/pdfit', 'packages/pdfit'] }));
  const sibling = join(root, 'apps', 'unrelated', 'src');
  await mkdir(sibling, { recursive: true });
  await writeFile(join(sibling, 'ignored.ts'), 'send({ max_tokens: 1 });');
  const isolated = spawnSync(process.execPath, [script, root], { encoding: 'utf8' });
  assert.equal(isolated.status, 0, isolated.stderr);
  for (const [module, name, source] of [
    ['apps/pdfit', 'app', 'send({ max_completion_tokens: 8192 });'],
    ['packages/pdfit', 'google', 'send({ generationConfig: { maxOutputTokens: 1000 } });'],
    ['packages/pdfit', 'local', 'send({ options: { ["num_predict"]: 123 } });'],
  ]) {
    const directory = join(root, module, 'src');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, name + '.ts'), source);
  }
  const rejected = spawnSync(process.execPath, [script, root], { encoding: 'utf8' });
  assert.equal(rejected.status, 1, rejected.stderr);
  for (const key of ['max_completion_tokens', 'maxOutputTokens', 'num_predict']) {
    assert.ok(rejected.stderr.includes(`LLM requests may not set ${key}.`));
  }
});
