import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { AiModelQueue } from '@pdfit/pdfit/server';
import { comicAiRequest } from '../dist/server/services/comicAiRequest.js';
import { createComicAiText } from '../dist/server/services/comicAiText.js';
import { createComicAiImageHandler } from '../dist/server/services/comicAiImage.js';

test('only the configured origin receives authenticated ComicAI requests', async () => {
  const requests = [];
  const send = comicAiRequest('http://comicai.test:18330', async (url, init) => {
    requests.push([String(url), init]);
    return new Response();
  });
  const headers = { Authorization: 'Bearer test-key' };
  assert.throws(() => send('http://comicai.test:19490/v1/sets', { headers }));
  await send('http://comicai.test:18330/v1/sets', { headers });
  assert.deepEqual(requests, [['http://comicai.test:18330/v1/sets', { headers, redirect: 'error' }]]);
});

test('image generation and redraw resolve the selected model and share its request slots', { timeout: 5000 }, async (t) => {
  let selected;
  let responseBody;
  let holdResponse = false;
  const requestQueue = new AiModelQueue();
  const queueRun = t.mock.method(requestQueue, 'run');
  const forwarded = [];
  const handler = createComicAiImageHandler({ resolveMedia: async (role) => {
    assert.equal(role, 'image');
    return selected;
  } }, 'comicai-token', async (url, init) => {
    forwarded.push({ route: url.pathname, auth: init.headers.get('authorization'),
      model: typeof init.body === 'string' ? JSON.parse(init.body).model : init.body.get('model'),
      references: typeof init.body === 'string' ? 0 : init.body.getAll('image[]').length });
    if (holdResponse) return new Response(new ReadableStream({ start(controller) {
      responseBody = controller;
      controller.enqueue(new TextEncoder().encode('{'));
    } }));
    return Response.json({ data: [{ b64_json: 'cG5n' }] });
  });
  const listener = express().use(express.json()).post('/images', handler).listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => {
    listener.closeAllConnections();
    return new Promise((resolve) => listener.close(resolve));
  });
  const call = (references, token = 'comicai-token') => fetch(`http://127.0.0.1:${listener.address().port}/images`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ model: 'ignored', prompt: 'Draw a cup', size: '1024x1024', quality: 'auto', references }),
  });
  assert.equal((await call([], 'wrong-token')).status, 401);
  assert.equal((await call([])).status, 503);
  function select(id, name) {
    selected = { server: { id, url: 'http://images.test/v1' }, model: { name },
      headers: { Authorization: `Bearer model-${id}` }, requestQueue, timeoutMs: 60_000 };
  }
  select(1, 'first');
  assert.equal((await call([])).status, 200);
  select(2, 'second');
  assert.equal((await call(['cG5n'])).status, 200);
  assert.deepEqual(forwarded, [
    { route: '/v1/images/generations', auth: 'Bearer model-1', model: 'first', references: 0 },
    { route: '/v1/images/edits', auth: 'Bearer model-2', model: 'second', references: 1 },
  ]);
  holdResponse = true;
  const generated = await call([]);
  const redraw = call(['cG5n']);
  for (let attempt = 0; !requestQueue.waiting && attempt < 100; attempt++) await delay(5);
  try {
    assert.equal(requestQueue.waiting, 1);
    assert.deepEqual(forwarded.map(({ route }) => route), ['/v1/images/generations', '/v1/images/edits', '/v1/images/generations']);
  } finally {
    holdResponse = false;
    responseBody.close();
  }
  await generated.text();
  assert.equal((await redraw).status, 200);
  assert.equal(forwarded.at(-1).route, '/v1/images/edits');
  assert.deepEqual(queueRun.mock.calls.map(({ arguments: [options] }) => options.timeoutMs), [60_000, 60_000, 60_000, 60_000]);
});

test('relay uses the saved choice and the LLM role timeout', async (t) => {
  const server = { id: 1, url: 'http://models.test/v1', connectionVersion: 'v1', headers: { Authorization: 'Bearer upstream' },
    llmCandidates: [{ id: 'a', name: 'first' }, { id: 'b', name: 'second' }] };
  let choice = null;
  const sent = [];
  const queue = new AiModelQueue();
  const queueRun = t.mock.method(queue, 'run');
  const { router, resolve } = createComicAiText({
    defaultModels: async () => ({ llm: choice, timeoutMinutes: { llm: 9 } }),
    listAiServers: async (_db, id) => id === server.id ? [server] : [],
  }, 'comicai-token', async (url, init) => {
    sent.push({ url, init, body: JSON.parse(init.body) });
    return Response.json({ choices: [{ message: { content: 'hello' } }] });
  }, queue);
  assert.equal(await resolve(), null);
  choice = { serverId: 1, modelId: 'a' };
  const first = await resolve();
  choice = { serverId: 1, modelId: 'b' };
  const second = await resolve();
  assert.equal(first.model, 'first');
  assert.equal(second.model, 'second');
  assert.deepEqual(Object.keys(second).sort(), ['connectionVersion', 'model', 'modelId', 'serverId']);

  const listener = express().use(express.json()).use(router).listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const url = 'http://127.0.0.1:' + listener.address().port + '/chat/completions';
  const messages = [{ role: 'system', content: 'instruction' }, { role: 'user', content: 'context' }];
  const call = (selection, token = 'comicai-token', logitBias) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ selection, request: { model: 'ignored', messages, logit_bias: logitBias } }),
  });
  try {
    assert.equal((await call(first, 'untrusted')).status, 401);
    assert.equal((await call({ ...first, connectionVersion: 'old' })).status, 409);
    assert.equal((await call(first, 'comicai-token', { invalid: -90 })).status, 400);
    assert.equal(sent.length, 0);
    assert.equal((await call(first)).status, 200);
    const logitBias = { '36298': -80, '85951': -80 };
    assert.equal((await call(second, 'comicai-token', logitBias)).status, 200);
    assert.deepEqual(sent.map(({ body }) => body.model), ['first', 'second']);
    assert.equal(sent[0].body.logit_bias, undefined);
    assert.deepEqual(sent[1].body.logit_bias, logitBias);
    assert.deepEqual(queueRun.mock.calls.map(({ arguments: [options] }) => options.timeoutMs), [540_000, 540_000]);
    assert.ok(sent.every(({ url, init }) => url === 'http://models.test/v1/chat/completions' &&
      init.headers.Authorization === 'Bearer upstream' && init.redirect === 'error'));
  } finally {
    await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  }
});
