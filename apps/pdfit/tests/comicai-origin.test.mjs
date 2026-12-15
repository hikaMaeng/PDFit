import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { AiModelQueue, STUDY_EDUCATION_MODEL_PATH } from '@pdfit/pdfit/server';
import { createComicAiRelayRouter } from '../dist/server/runtime/comicAiRelay.js';
import { comicAiRequest } from '../dist/server/services/comicAiRequest.js';
import { comicAiChatBody, createComicAiText } from '../dist/server/services/comicAiText.js';
import { createComicAiImageHandler } from '../dist/server/services/comicAiImage.js';

async function listenForRelay(t, handler, token = 'comicai-token') {
  const server = express().use(STUDY_EDUCATION_MODEL_PATH, createComicAiRelayRouter(token, handler));
  server.use((_req, res) => res.status(401).json({ error: 'AUTH_REQUIRED' }));
  const listener = server.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => {
    listener.closeAllConnections();
    return new Promise(resolve => listener.close(resolve));
  });
  return 'http://127.0.0.1:' + listener.address().port;
}

test('only the two relay POSTs accept a service token before browser authorization', async (t) => {
  const paths = [];
  const handle = (req, res) => { paths.push(req.path); res.sendStatus(204); };
  const base = await listenForRelay(t, handle);
  const url = base + STUDY_EDUCATION_MODEL_PATH;
  const call = (address, method = 'POST', token = 'comicai-token') => fetch(address, {
    method, headers: { Authorization: 'Bearer ' + token },
  });
  assert.equal((await call(url + '/chat/completions')).status, 204);
  assert.equal((await call(url + '/images')).status, 204);
  assert.equal((await call(url + '/images', 'POST', 'bad')).status, 401);
  assert.equal((await call(url + '/images', 'GET')).status, 401);
  assert.deepEqual(await (await call(url + '/other')).json(), { error: 'AUTH_REQUIRED' });
  assert.deepEqual(await (await call(base + '/api/settings')).json(), { error: 'AUTH_REQUIRED' });
  const unconfigured = await listenForRelay(t, handle, '');
  assert.equal((await call(unconfigured + STUDY_EDUCATION_MODEL_PATH + '/images')).status, 401);
  assert.deepEqual(paths, ['/chat/completions', '/images']);
});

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
  } }, async (url, init) => {
    forwarded.push({ route: url.pathname, auth: init.headers.get('authorization'),
      model: typeof init.body === 'string' ? JSON.parse(init.body).model : init.body.get('model'),
      references: typeof init.body === 'string' ? 0 : init.body.getAll('image[]').length });
    if (holdResponse) return new Response(new ReadableStream({ start(controller) {
      responseBody = controller;
      controller.enqueue(new TextEncoder().encode('{'));
    } }));
    return Response.json({ data: [{ b64_json: 'cG5n' }] });
  });
  const base = await listenForRelay(t, handler);
  const call = (references, token = 'comicai-token') => fetch(base + STUDY_EDUCATION_MODEL_PATH + '/images', {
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
  selected.server.mediaCandidates = [{ role: 'imageEdit', name: 'dedicated-editor', useForEdits: true }];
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
  assert.equal(forwarded.at(-1).model, 'dedicated-editor');
  assert.equal(forwarded.at(-2).model, 'second');
  assert.deepEqual(queueRun.mock.calls.map(({ arguments: [options] }) => options.timeoutMs), [60_000, 60_000, 60_000, 60_000]);
});

test('a ComicAI model override on the selected provider uses its own text-only settings', async (t) => {
  const settings = { resolveMedia: async () => ({
    server: { id: 1, url: 'http://images.test/v1' }, model: { name: 'server-default' },
    requestQueue: new AiModelQueue(), timeoutMs: 60_000,
  }) };
  const forwarded = [];
  const handler = createComicAiImageHandler(settings, async (url, init) => {
    forwarded.push({ route: url.pathname, body: JSON.parse(init.body) });
    return Response.json({ data: [{ b64_json: 'cG5n' }] });
  }, { modelOverride: 'text-only', textOnlyModels: new Set(['text-only']), negativePrompt: 'printed forms, inset portraits' });
  const base = await listenForRelay(t, handler);
  const response = await fetch(base + STUDY_EDUCATION_MODEL_PATH + '/images', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer comicai-token' },
    body: JSON.stringify({ prompt: 'Sujin wears a green coat.', size: '1024x1024', quality: 'auto', references: ['cG5n'] }),
  });
  assert.equal(response.status, 200);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].route, '/v1/images/generations');
  assert.equal(forwarded[0].body.model, 'text-only');
  assert.match(forwarded[0].body.prompt, /^Sujin wears a green coat\..*No reference images are attached\./);
  assert.equal(forwarded[0].body.references, undefined);
  assert.equal(forwarded[0].body.response_format, 'b64_json');
  assert.equal(forwarded[0].body.negative_prompt, 'printed forms, inset portraits');
});

test('a selected editor handles reference images even with a text-only generation override', async t => {
  const settings = { resolveMedia: async () => ({
    server: { id: 1, url: 'http://images.test/v1',
      mediaCandidates: [{ role: 'imageEdit', name: 'editor', quality: 'high', useForEdits: true }] },
    model: { name: 'generator' }, requestQueue: new AiModelQueue(), timeoutMs: 60_000,
  }) };
  const handler = createComicAiImageHandler(settings, async (url, init) => {
    assert.equal(url.pathname, '/v1/images/edits');
    assert.equal(init.body.get('model'), 'editor');
    assert.equal(init.body.get('quality'), 'high');
    assert.equal(init.body.getAll('image[]').length, 1);
    return Response.json({ data: [] });
  }, { modelOverride: 'text-only', textOnlyModels: new Set(['text-only']) });
  const base = await listenForRelay(t, handler);
  const response = await fetch(base + STUDY_EDUCATION_MODEL_PATH + '/images', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer comicai-token' },
    body: JSON.stringify({ prompt: 'Draw', size: '1024x1024', quality: 'auto', references: ['cG5n'] }),
  });
  assert.equal(response.status, 200);
});

test('the ComicAI image relay passes an optional unsigned seed to FLUX generations', async (t) => {
  const flux = 'unsloth-flux2-klein-9b';
  const requestQueue = new AiModelQueue();
  const forwarded = [];
  let model = flux;
  const handler = createComicAiImageHandler({ resolveMedia: async () => ({
    server: { id: 1, url: 'http://images.test/v1' }, model: { name: model }, requestQueue, timeoutMs: 60_000,
  }) }, async (url, init) => {
    assert.equal(url.pathname, '/v1/images/generations');
    forwarded.push(JSON.parse(init.body));
    return Response.json({ data: [{ b64_json: 'cG5n' }] });
  }, { textOnlyModels: new Set([flux]) });
  const base = await listenForRelay(t, handler);
  const call = (seed) => fetch(base + STUDY_EDUCATION_MODEL_PATH + '/images', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer comicai-token' },
    body: JSON.stringify({ prompt: 'Draw a cup.', size: '1024x1024', quality: 'auto', references: [], seed }),
  });
  for (const seed of [-1, 0x1_0000_0000, 0.5, '12', null]) {
    assert.equal((await call(seed)).status, 400);
  }
  for (const seed of [undefined, 0, 0xffff_ffff]) {
    assert.equal((await call(seed)).status, 200);
  }
  model = 'other-image-model';
  assert.equal((await call(42)).status, 200);
  assert.deepEqual(forwarded.map(({ seed }) => seed), [undefined, 0, 0xffff_ffff, undefined]);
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
  }, async (url, init) => {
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

  const base = await listenForRelay(t, router);
  const url = base + STUDY_EDUCATION_MODEL_PATH + '/chat/completions';
  const messages = [{ role: 'system', content: 'instruction' }, { role: 'user', content: 'context' }];
  const call = (selection, token = 'comicai-token', logitBias) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ selection, request: { model: 'ignored', messages, logit_bias: logitBias } }),
  });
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
});

test('recovered Korean Qwen4 verification forwards only the fixed thinking flag', () => {
  const chatTemplate = { enable_thinking: false };
  const messageData = { assignment: 'verify_scene_leaf', verificationScope: 'facts', language: 'ko' };
  const messages = (data = messageData) => [{ role: 'system', content: 'Instructions' },
    { role: 'user', content: JSON.stringify(data), name: 'not-forwarded' }];
  const input = {
    model: 'ignored', messages: messages(), response_format: { type: 'json_schema', json_schema: { name: 'verify' } },
    reasoning_effort: 'none', logit_bias: { '36298': -80 }, chat_template_kwargs: chatTemplate,
  };
  const facts = comicAiChatBody('qwen4-35b', input);
  assert.deepEqual(facts, {
    model: 'qwen4-35b', messages: [{ role: 'system', content: 'Instructions' },
      { role: 'user', content: JSON.stringify(messageData) }], response_format: input.response_format,
    reasoning_effort: 'none', logit_bias: input.logit_bias, chat_template_kwargs: chatTemplate,
  });
  assert.notEqual(facts.chat_template_kwargs, chatTemplate);
  const continuity = comicAiChatBody('qwen4-35b-a3b', {
    ...input, response_format: { type: 'json_object' }, messages: messages({ ...messageData, language: 'KO-KR', verificationScope: 'continuity' }),
  });
  assert.deepEqual(continuity.chat_template_kwargs, chatTemplate);

  for (const options of [
    { chat_template_kwargs: { enable_thinking: true } },
    { chat_template_kwargs: { enable_thinking: 'false' } },
    { chat_template_kwargs: { enable_thinking: false, arbitrary: true } },
    { chat_template_kwargs: [{ enable_thinking: false }] }, { chat_template_kwargs: null }, { chat_template_kwargs: undefined },
    { reasoning_effort: 'low' }, { response_format: undefined }, { response_format: { type: 'text' } },
    { messages: messages({ ...messageData, assignment: 'revise_scene_leaf' }) },
    { messages: messages({ ...messageData, verificationScope: undefined }) },
    { messages: messages({ ...messageData, verificationScope: 'other' }) },
    { messages: messages({ ...messageData, language: 'en' }) },
    { messages: messages({ ...messageData, language: 'ko\n' }) },
    { messages: [input.messages[0], { role: 'user', content: 'Supplied as plain text' }] },
  ]) {
    const request = { ...input, ...options };
    const body = comicAiChatBody('qwen4-35b', request);
    assert.equal(Object.hasOwn(body, 'chat_template_kwargs'), false);
    assert.equal(body.reasoning_effort, request.reasoning_effort);
    assert.equal(body.response_format, request.response_format);
    assert.equal(body.logit_bias, input.logit_bias);
  }
  for (const model of ['qwen36-35b', 'qwen4-35b-shadow', 'qwen4-35b\n']) {
    assert.equal(Object.hasOwn(comicAiChatBody(model, input), 'chat_template_kwargs'), false);
  }
});

test('Korean Qwen4 allows fixed thinking off for causal writing and timed-out reader checks only', () => {
  const chatTemplate = { enable_thinking: false };
  const request = (data, type = 'json_schema') => ({
    messages: [{ role: 'system', content: 'Instructions' }, { role: 'user', content: JSON.stringify({ language: 'ko-KR', ...data }) }],
    response_format: { type }, reasoning_effort: 'none', logit_bias: { '36298': -80 }, chat_template_kwargs: chatTemplate,
  });
  const causal = { lessonPlan: { causal: true } };
  const timeout = { timeoutRecovery: true };
  const writing = ['objectives', 'episode_match', 'visuals', 'scenario_outline', 'draft_scene_group', 'critique', 'revise_scene_group', 'revise_scene_leaf', 'revision'];
  const reviews = ['lesson_review', 'volume_review'];
  for (const assignment of [...writing, ...reviews]) {
    const data = { assignment, ...(writing.includes(assignment) ? causal : timeout) };
    for (const [model, type] of [['qwen4-35b', 'json_schema'], ['qwen4-35b-a3b', 'json_object']]) {
      const input = request(data, type);
      const body = comicAiChatBody(model, input);
      assert.deepEqual(body, { model, ...input });
      assert.notEqual(body.chat_template_kwargs, chatTemplate);
      const preferred = comicAiChatBody(model, input, { reasoning: true });
      assert.equal(Object.hasOwn(preferred, 'chat_template_kwargs'), false);
      assert.equal(preferred.reasoning_effort, 'medium');
    }
    for (const patch of [
      { language: 'en' }, { language: 'kor' }, { language: null },
      { assignment: 'scenario_draft' }, { assignment: 'storyboard' }, { assignment: 'verify_scene_leaf' },
      { assignment: 'volume_review_extra' }, { assignment: 'revision ' },
      ...(writing.includes(assignment) ? [
        { lessonPlan: undefined, ...timeout }, { lessonPlan: { causal: false } }, { lessonPlan: { causal: 'true' } },
        { lessonPlan: [{ causal: true }] }, { lessonPlan: null },
      ] : [
        { timeoutRecovery: undefined, ...causal }, { timeoutRecovery: false }, { timeoutRecovery: 'true' }, { timeoutRecovery: 1 },
      ]),
    ]) {
      const body = comicAiChatBody('qwen4-35b', request({ ...data, ...patch }));
      assert.equal(Object.hasOwn(body, 'chat_template_kwargs'), false, JSON.stringify({ assignment, patch }));
    }
    for (const patch of [
      { response_format: { type: 'text' } }, { reasoning_effort: 'low' }, { reasoning_effort: undefined },
      { chat_template_kwargs: { enable_thinking: false, extra: 1 } }, { chat_template_kwargs: undefined },
      { chat_template_kwargs: { enable_thinking: 'false' } },
    ]) {
      const body = comicAiChatBody('qwen4-35b', { ...request(data), ...patch });
      assert.equal(Object.hasOwn(body, 'chat_template_kwargs'), false);
    }
    assert.equal(Object.hasOwn(comicAiChatBody('qwen4-35b-shadow', request(data)), 'chat_template_kwargs'), false);
  }
});

test('a Korean Qwen4 revision without a causal plan requires a small timed-out group to disable thinking', () => {
  const chatTemplate = { enable_thinking: false };
  const first = { page: 7, action: '카드를 두 줄로 놓는다.', dialogue: [{ speaker: 'c1', text: '두 줄에 같은 수가 있어.' }] };
  const second = { page: 8, action: '오른쪽 줄에서 카드 한 장을 옮긴다.', dialogue: [] };
  const data = {
    assignment: 'revise_scene_group', recoveryScope: 'timed_out_revision', completeStory: true,
    language: 'ko', firstScene: 9, scenes: [first],
  };
  const messages = context => [{ role: 'system', content: 'Instructions' },
    { role: 'user', content: JSON.stringify(context) }];
  const request = {
    messages: messages(data), response_format: { type: 'json_schema' }, reasoning_effort: 'none',
    logit_bias: { '36298': -80 }, chat_template_kwargs: chatTemplate,
  };

  assert.deepEqual(comicAiChatBody('qwen4-35b', request), { model: 'qwen4-35b', ...request });
  const twoScenes = { ...request, response_format: { type: 'json_object' },
    messages: messages({ ...data, language: 'KO-KR', scenes: [first, second] }) };
  assert.deepEqual(comicAiChatBody('qwen4-35b-a3b', twoScenes, { reasoning: false }).chat_template_kwargs, chatTemplate);

  for (const patch of [
    { assignment: 'revise_scene_leaf' }, { assignment: 'draft_scene_group' },
    { recoveryScope: undefined }, { recoveryScope: 'first_revision' }, { verificationScope: 'facts', recoveryScope: undefined },
    { completeStory: undefined }, { completeStory: false }, { completeStory: 'true' },
    { firstScene: undefined }, { firstScene: 0 }, { firstScene: -1 }, { firstScene: 1.2 },
    { firstScene: '9' }, { firstScene: Number.MAX_SAFE_INTEGER + 1 },
    { scenes: undefined }, { scenes: {} }, { scenes: [] }, { scenes: [first, second, first] },
    { scenes: [null] }, { scenes: ['scene'] }, { scenes: [[first]] }, { scenes: [first, {}] },
    { scenes: [{ ...first, page: undefined }] }, { scenes: [{ ...first, page: 0 }] },
    { scenes: [{ ...first, page: Number.MAX_SAFE_INTEGER + 1 }] },
    { scenes: [{ ...first, action: '   ' }] }, { scenes: [{ ...first, action: false }] },
    { scenes: [{ ...first, dialogue: undefined }] }, { scenes: [{ ...first, dialogue: {} }] },
    { language: 'en' }, { language: 'ko\n' }, { language: 'korean' },
  ]) {
    const body = comicAiChatBody('qwen4-35b', { ...request, messages: messages({ ...data, ...patch }) });
    assert.equal(Object.hasOwn(body, 'chat_template_kwargs'), false, JSON.stringify(patch));
  }
  for (const patch of [
    { reasoning_effort: undefined }, { reasoning_effort: 'low' }, { response_format: { type: 'text' } },
    { chat_template_kwargs: undefined }, { chat_template_kwargs: { enable_thinking: true } },
    { chat_template_kwargs: { enable_thinking: false, other: true } },
  ]) {
    assert.equal(Object.hasOwn(comicAiChatBody('qwen4-35b', { ...request, ...patch }), 'chat_template_kwargs'), false);
  }
  for (const model of ['qwen36-35b', 'qwen4-35b-shadow', 'qwen4-35b\n']) {
    assert.equal(Object.hasOwn(comicAiChatBody(model, request), 'chat_template_kwargs'), false);
  }
  const preferred = comicAiChatBody('qwen4-35b', request, { reasoning: true, temperature: 0.4 });
  assert.equal(Object.hasOwn(preferred, 'chat_template_kwargs'), false);
  assert.equal(preferred.reasoning_effort, 'medium');
  assert.equal(preferred.temperature, 0.4);
  assert.equal(preferred.logit_bias, request.logit_bias);
});
