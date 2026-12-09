import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import express from 'express';
import { comicAiRequest } from '../dist/server/services/comicAiRequest.js';
import { createComicAiText } from '../dist/server/services/comicAiText.js';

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

test('relay uses the specified saved choice and keeps both credentials on their own connections', async () => {
  const server = { id: 1, url: 'http://models.test/v1', connectionVersion: 'v1', headers: { Authorization: 'Bearer upstream' },
    llmCandidates: [{ id: 'a', name: 'first' }, { id: 'b', name: 'second' }] };
  let choice = null;
  const sent = [];
  const { router, resolve } = createComicAiText({
    defaultModels: async () => ({ llm: choice }),
    listAiServers: async (_db, id) => id === server.id ? [server] : [],
  }, 'comicai-token', async (url, init) => {
    sent.push({ url, init, body: JSON.parse(init.body) });
    return Response.json({ choices: [{ message: { content: 'hello' } }] });
  });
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
    assert.ok(sent.every(({ url, init }) => url === 'http://models.test/v1/chat/completions' &&
      init.headers.Authorization === 'Bearer upstream' && init.redirect === 'error'));
  } finally {
    await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  }
});
