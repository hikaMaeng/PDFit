import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import express from 'express';
import { readNarration } from '../dist/server/page-speech/narration.js';
import { createPageSpeechPlanner } from '../dist/server/page-speech/script.js';
import { createPageSpeechRouter } from '../dist/server/page-speech/router.js';
import { createViewerAiRouter } from '../dist/server/services/viewerAi.js';
import { hasLegacySpeechBoundaries, pageSpeechCandidates, pageSpeechMessages, readPageSpeechSelection, splitPageSpeechText } from '../dist/server/page-speech/prompt.js';
import { streamPageSpeech } from '../dist/server/page-speech/synthesis.js';
import { AiModelQueue } from '../dist/server/services/aiModelQueue.js';
import { createPageSpeechAudioCache, speechAudioProfile } from '../dist/server/page-speech/audioCache.js';
import { createOcrService } from '../dist/server/ocr/ocrService.js';
import { createOcrRouter } from '../dist/server/routes/ocr.js';
import { readServerSentData } from '../dist/common/protocol/server-sent-data.js';
import { fetchPageSpeechScript } from '../dist/front/api/pageSpeech.js';
import { pageSpeechModel } from '../dist/front/model/pageSpeech.js';
import { pageSpeechScriptModel } from '../dist/front/model/pageSpeechScript.js';
import { pageOcrModel } from '../dist/front/model/pageOcr.js';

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
  const literal = ['Figure 2 shows why it works.', '원래 표기와 오탈쟈도 그대로다!', '그림 10.13 에서 보이는 수치다.'];
  assert.deepEqual(pageSpeechCandidates(body), literal);
  assert.deepEqual(readPageSpeechSelection('{"sentences":[1,2,3]}', literal), literal);
  assert.match(pageSpeechMessages(literal)[0].content, /Do not summarize, rewrite/);
  assert.match(pageSpeechMessages(literal)[0].content, /When unsure, keep the candidate/);
});

test('visual narration keeps inline terms, removing duplicate glosses and repairing only repeated phrases', () => {
  const source = '진폭차를 실수부에 넣고, 진폭차를 실수부에 넣습니다.';
  assert.deepEqual(readNarration('진폭치를 실수부에 넣습니다. Phase1은 그대로 둡니다.', source),
    ['진폭차를 실수부에 넣습니다.', 'Phase1은 그대로 둡니다.']);
  assert.deepEqual(readNarration('진폭치를 실수부에 넣습니다.', '진폭차를 실수부에 넣습니다.'), ['진폭치를 실수부에 넣습니다.']);
  assert.deepEqual(readNarration('미분방정식 differential equation 을 풉니다.\nDCT(discrete cosine transform)와 Laplace Transform을 씁니다.', ''),
    ['미분방정식을 풉니다.', 'DCT와 Laplace Transform을 씁니다.']);
  assert.deepEqual(readNarration('<EMPTY>', ''), []);
});

test('layout mode builds scripts from old text and edits without an image or a language model', async () => {
  const plan = createPageSpeechPlanner({
    getPageSpeechScript: async () => ({ sentences: null, scriptRevision: null }),
    renderPageImage: async () => assert.fail('image request'),
    savePageSpeechScript: async (...args) => ({ sentences: args[5], scriptRevision: changed }),
  }, {
    resolveOcrModel: async () => 'pdfit-ocr-layout',
    resolveModel: async () => assert.fail('generic LLM'),
    resolveNarration: async () => assert.fail('visual narration'),
  });
  for (const edited of [false, true]) {
    const script = await plan(input, '●미분방정식 differential equation 을 풉니다.\n~~~py\nprint(3)\n~~~\n| 그림 제목 |\nDCT와 DST를 씁니다.',
      new AbortController().signal, edited);
    assert.deepEqual(script.sentences, ['미분방정식을 풉니다.', 'DCT와 DST를 씁니다.']);
  }
});

test('visual narration reads the page once, preserves edits and never caches broken output', async () => {
  let saved = null;
  let renders = 0;
  let answer = '● 미분방정식을 푼다. Phase1을 구한다.\n◆\n| 그림 제목 |\n~~~js\nconst a = 5;\n~~~\n출처] https://example.org';
  const requests = [];
  const plan = createPageSpeechPlanner({
    getPageSpeechScript: async () => saved ?? { sentences: null, scriptRevision: null },
    renderPageImage: async (...args) => {
      assert.deepEqual(args, [input.folder, input.filename, 0, 1024]);
      renders++;
      return { jpegBase64: 'YWJj' };
    },
    savePageSpeechScript: async (...args) => (saved = { sentences: args[5], scriptRevision: changed }),
  }, {
    resolveModel: async () => assert.fail('generic LLM'),
    resolveNarration: async () => ({ baseUrl: 'http://fixture/v1', model: 'vision' }),
    request: async (_, init) => {
      requests.push(JSON.parse(init.body));
      return Response.json({ choices: [{ message: { content: answer } }] });
    },
  });
  const run = (edited = false) => plan(input, original, new AbortController().signal, edited);
  const [a, b] = await Promise.all([run(), run()]);
  assert.deepEqual(a.sentences, ['미분방정식을 푼다.', 'Phase1을 구한다.']);
  assert.deepEqual(a, b);
  assert.equal((await run()).cached, true);
  assert.equal(renders, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'vision');
  assert.equal(requests[0].messages[0].content[0].image_url.url, 'data:image/jpeg;base64,YWJj');
  assert.doesNotMatch(requests[0].messages[0].content[1].text, /Running title/);
  assert.doesNotMatch(requests[0].messages[0].content[1].text, /이름 \| 값/);
  saved = null;
  answer = '{"sentences":[1]}';
  await assert.rejects(run(true), /Expected narration/);
  assert.match(requests[1].messages[0].content[1].text, /이름 \| 값/);
  assert.equal(saved, null);
});

test('citations and section headings preserve the intended sentence boundaries', () => {
  const source = 'Holtzman et al.(2020)[52]은 핵심 샘플링을 제안했다. 다음 설명이다.\n\n어텐션 유형\n스케일링된 점곱 어텐션은 덧셈 어텐션과 곱셈 어텐션을 포함하는 메커니즘이다. Zhai et al.(2021)[57]은 다른 구조를 제안했다.';
  const expected = [
    'Holtzman et al.은 핵심 샘플링을 제안했다.',
    '다음 설명이다.',
    '어텐션 유형',
    '스케일링된 점곱 어텐션은 덧셈 어텐션과 곱셈 어텐션을 포함하는 메커니즘이다.',
    'Zhai et al.은 다른 구조를 제안했다.',
  ];
  assert.deepEqual(pageSpeechCandidates(source), expected);
  assert.equal(hasLegacySpeechBoundaries(source, pageSpeechCandidates(source, true)), true);
  assert.equal(hasLegacySpeechBoundaries(source, ['사용자가 직접 저장한 문장.']), false);
  assert.equal(hasLegacySpeechBoundaries(source, expected), false);
  assert.deepEqual(splitPageSpeechText('Dr. Lee and Zhai et al. report the result. A new sentence.'),
    ['Dr. Lee and Zhai et al. report the result.', 'A new sentence.']);
  assert.deepEqual(splitPageSpeechText('I cited Zhai et al. The next sentence starts here.'),
    ['I cited Zhai et al.', 'The next sentence starts here.']);
});

test('the script endpoint caches only the selected sentences and TTS receives exactly those sentences', { timeout: 8000 }, async (t) => {
  const calls = [];
  const cache = new Map();
  let page = { revision, text: original, source: 'vision' };
  let answer = '{"sentences":[2,3]}';
  let modelAvailable = true;
  let modelStatus = 200;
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
        if (modelStatus !== 200) return new Response('upstream details', { status: modelStatus });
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
  const handoff = { ...input, details: true, expectedScriptRevision: fresh.scriptRevision };
  const response = await post('', handoff);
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
  const editedAudio = await post('', { ...input, details: true, progress: true });
  const lineEvents = [];
  for await (const data of readServerSentData(editedAudio.body)) {
    const event = JSON.parse(data);
    if (event.type === 'progress') lineEvents.push([event.index, event.state]);
  }
  assert.deepEqual(lineEvents.slice(0, 2), [[0, 'requested'], [1, 'requested']]);
  assert.deepEqual(lineEvents.slice(2).sort((a, b) => a[0] - b[0]), [[0, 'received'], [1, 'received']]);
  assert.deepEqual(calls.slice(3).map(({ body }) => body.input), edited.sentences);
  assert.equal((await post('/script', { ...input, scriptRevision: fresh.scriptRevision }, 'DELETE')).status, 409);
  const deleted = await (await post('/script', { ...input, scriptRevision: edited.scriptRevision }, 'DELETE')).json();
  assert.equal(deleted.sentences, null);
  assert.deepEqual(await (await post('/script/status')).json(), deleted);
  assert.match(await (await post('', handoff)).text(), /"code":"changed"/);
  assert.equal((await post('/script')).status, 503);
  assert.equal(calls.length, 5);

  page = { ...page, revision: changed };
  assert.equal((await post('')).status, 409);
  modelAvailable = true;
  answer = '{"sentences":[3,2]}';
  assert.deepEqual(await (await post('/script', { ...input, revision: changed })).json(), { code: 'extraction_failed' });
  assert.equal(cache.has(changed), false);
  assert.equal(calls.length, 6);
  for (const [status, code] of [[401, 'llm_access_denied'], [403, 'llm_access_denied'], [503, 'llm_unavailable']]) {
    modelStatus = status;
    const body = { ...input, revision: changed };
    const denied = await post('/script', body);
    assert.equal(denied.status, status === 503 ? 503 : 502);
    assert.deepEqual(await denied.json(), { code });
    const events = [];
    for await (const data of readServerSentData((await post('', body)).body)) events.push(JSON.parse(data));
    assert.deepEqual(events, [{ type: 'error', code }]);
    assert.equal(cache.has(changed), false);
  }
  modelStatus = 200;
  answer = '{"sentences":[2,3]}';
  assert.deepEqual((await (await post('/script', { ...input, revision: changed })).json()).sentences, sentences);
});

test('script preparation streams headers before the LLM answers and never synthesizes audio', { timeout: 5000 }, async (t) => {
  let finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  t.after(() => finish());
  let requests = 0;
  const app = express();
  app.use(express.json());
  app.use('/speech', createPageSpeechRouter({
    getCachedPage: async () => ({ revision, text: original, source: 'vision' }),
    getPageSpeechScript: async () => ({ sentences: null, scriptRevision: null }),
    savePageSpeechScript: async (_f, _n, _i, _r, _s, sentences) => ({ sentences, scriptRevision: randomUUID() }),
  }, {
    resolveModel: async () => ({ baseUrl: 'http://fixture/v1', model: 'selector' }),
    resolveSpeech: async () => null,
    request: async url => {
      assert.match(url, /chat\/completions$/);
      requests++;
      await waiting;
      if (requests > 1) throw new DOMException('Deadline', 'TimeoutError');
      return Response.json({ choices: [{ message: { content: '{"sentences":[2,3]}' } }] });
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/speech/script`;
  const http = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (_, init) => http(url, init));
  const signal = new AbortController().signal;
  const response = await http(url, {
    method: 'POST', body: JSON.stringify(input), headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
  });
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  finish();
  const events = [];
  for await (const data of readServerSentData(response.body)) events.push(JSON.parse(data));
  assert.deepEqual(events.map(event => event.type), ['script', 'done']);
  assert.deepEqual(events[0].script.sentences, sentences);
  assert.deepEqual(await fetchPageSpeechScript(input, null, signal), { error: 'llm_unavailable' });
  assert.equal(requests, 2);
});

test('the script client distinguishes a broken gateway from selection errors and supports JSON servers', async t => {
  const script = { sentences, scriptRevision: randomUUID(), cached: false };
  const frame = event => 'data: ' + JSON.stringify(event) + '\n\n';
  const data = frame({ type: 'script', script });
  const stream = body => new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  const replies = [
    stream(': keep-alive\n\n' + data + frame({ type: 'done' })),
    Response.json(script),
    Response.json({ code: 'extraction_failed' }, { status: 502 }),
    new Response('<html>Gateway Timeout</html>', { status: 504 }),
    stream(data),
    stream('data: bad\n\n'),
  ];
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    paths.push(url.split('/').at(-1));
    if (url.endsWith('/status')) return Response.json({ code: 'speech_failed' }, { status: 502 });
    assert.equal(options.headers.Accept, 'text/event-stream');
    return replies.shift();
  });
  const prepare = () => fetchPageSpeechScript(input, null, new AbortController().signal);
  assert.deepEqual(await prepare(), { script });
  assert.deepEqual(await prepare(), { script });
  assert.deepEqual(await prepare(), { error: 'extraction_failed' });
  for (let i = 0; i < 3; i++) assert.deepEqual(await prepare(), { error: 'script_unavailable' });
  assert.equal(replies.length, 0);
  assert.deepEqual(paths, ['script', 'script', 'script', 'script', 'status', 'script', 'status', 'script']);
});

test('a lost done event recovers only the saved script for the same PDF and OCR revision', async t => {
  const scriptRevision = randomUUID();
  const saved = { sentences, scriptRevision, lineIds: sentences.map(() => randomUUID()), audioReady: [] };
  const partial = { type: 'script', script: { ...saved, sentences: ['Unconfirmed.', 'Draft.'], cached: false } };
  const replies = [saved, { sentences: null, scriptRevision: randomUUID() }, { code: 'changed' }];
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url.split('/').at(-1), init.headers['X-Pdfit-Page-Revision'], JSON.parse(init.body)]);
    if (url.endsWith('/status')) {
      const body = replies.shift();
      return Response.json(body, { status: body.code ? 409 : 200 });
    }
    return new Response('data: ' + JSON.stringify(partial) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  const prepare = () => fetchPageSpeechScript(input, 'pdf-version', new AbortController().signal);
  assert.deepEqual(await prepare(), { script: { ...saved, cached: true } });
  assert.deepEqual(await prepare(), { error: 'script_unavailable' });
  assert.deepEqual(await prepare(), { error: 'changed' });
  assert.deepEqual(calls, Array(3).fill(['script', 'status']).flat().map(path => [path, 'pdf-version', input]));
});

test('a viewer reconnects to one active selection after the HTTP stream disconnects', { timeout: 8000 }, async t => {
  const app = express();
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const viewer = randomUUID();
  let selections = 0, saves = 0;
  const paths = [];
  app.use(express.json(), createViewerAiRouter());
  app.use('/api/ocr/page/speech', createPageSpeechRouter({
    getCachedPage: async () => ({ revision, text: original, source: 'vision' }),
    getPageSpeechScript: async () => ({ sentences: null, scriptRevision: null }),
    savePageSpeechScript: async (_f, _n, _i, _r, _s, sentences) => { saves++; return { sentences, scriptRevision: randomUUID() }; },
  }, {
    resolveModel: async () => ({ baseUrl: 'http://fixture/v1', model: 'selector' }),
    resolveSpeech: async () => null,
    request: async (_url, { signal }) => {
      selections++;
      started.resolve();
      await finish.promise;
      signal.throwIfAborted();
      return Response.json({ choices: [{ message: { content: '{"sentences":[2,3]}' } }] });
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { finish.resolve(); server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const http = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    paths.push(path.split('/').at(-1));
    const response = await http('http://127.0.0.1:' + server.address().port + path,
      { ...init, headers: { ...init.headers, 'X-PDFit-Viewer': viewer } });
    if (paths.length === 1) {
      await started.promise;
      await response.body.cancel();
      throw new TypeError('connection lost');
    }
    if (paths.length === 3) finish.resolve();
    return response;
  });
  const result = await fetchPageSpeechScript(input, null, new AbortController().signal);
  assert.deepEqual(result.script?.sentences, sentences);
  assert.deepEqual(paths, ['script', 'status', 'script']);
  assert.equal(selections, 1);
  assert.equal(saves, 1);
});

test('gateway recovery stops after one retry, and cancellation prevents further work', async t => {
  const calls = [];
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.split('/').at(-1));
    if (calls.length === 5) controller.abort();
    return url.endsWith('/status') ? Response.json({ sentences: null, scriptRevision: null })
      : new Response('Bad Gateway', { status: 502 });
  });
  const prepare = () => fetchPageSpeechScript(input, null, controller.signal);
  assert.deepEqual(await prepare(), { error: 'script_unavailable' });
  await assert.rejects(prepare(), { name: 'AbortError' });
  assert.deepEqual(calls, ['script', 'status', 'script', 'status', 'script']);
});

test('line audio survives restart and insertion; editing, clearing and OCR deletion invalidate only the intended files', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-line-audio-'));
  const endpoint = { baseUrl: 'http://fixture/v1', model: 'voice', voice: 'sample' };
  const profile = speechAudioProfile(endpoint);
  const cacheRoot = path.join(root, 'speech-audio');
  let indexed = 'Same. Same. Keep.';
  const source = {
    resolveSourcePath: async () => '/fixture.pdf',
    sourceStamps: async () => ({ stamp: '1-1', cacheStamp: '1-1' }),
    submit: () => 'unknown-type',
    cacheRoot: path.join(root, 'ocr'),
    pageSearchIndex: {
      listBooks: async () => [], save: async () => {},
      readPage: async () => indexed, removePage: async () => { indexed = null; },
    },
  };
  let audio = createPageSpeechAudioCache(cacheRoot);
  let ocr = createOcrService({ ...source, speechAudio: audio });
  const current = { ...input, revision: (await ocr.getCachedPage(input.folder, input.filename, 0)).revision };
  const calls = [];
  let delayed;
  const options = {
    resolveModel: async () => null,
    resolveSpeech: async () => endpoint,
    request: async (_url, init) => {
      const text = JSON.parse(init.body).input;
      calls.push(text);
      if (delayed && text === 'Hold.') await delayed;
      return new Response(new Uint8Array([calls.length, 99]), { headers: { 'content-type': 'audio/mpeg' } });
    },
  };
  let speechRouter;
  let ocrRouter;
  const restart = () => {
    audio = createPageSpeechAudioCache(cacheRoot);
    ocr = createOcrService({ ...source, speechAudio: audio });
    speechRouter = createPageSpeechRouter(ocr, { ...options, audioCache: audio });
    ocrRouter = createOcrRouter(ocr);
  };
  const initial = await ocr.savePageSpeechScript(input.folder, input.filename, 0, current.revision, null, ['Same.', 'Same.', 'Keep.']);
  restart();
  const app = express();
  app.use(express.json());
  app.use('/speech', (...args) => speechRouter(...args));
  app.use('/ocr', (...args) => ocrRouter(...args));
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const request = (path, extra, method = 'POST') => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...current, ...extra }),
  });
  const play = () => request('/speech', { details: true, progress: true });
  const status = async () => (await request('/speech/script/status')).json();
  const edit = async (script, extra) => (await request('/speech/script', { scriptRevision: script.scriptRevision, ...extra }, 'PUT')).json();
  // Parallel cache lookups can reorder synthesis requests. Playback must still follow the script.
  const firstPlay = [];
  for await (const data of readServerSentData((await play()).body)) firstPlay.push(JSON.parse(data));
  assert.equal(firstPlay.at(-1).type, 'done');
  assert.deepEqual([...calls].sort(), ['Keep.', 'Same.', 'Same.']);
  const played = firstPlay.filter(event => event.type === 'audio').map(event => Buffer.from(event.data, 'base64'));
  assert.deepEqual(played, await Promise.all(initial.lineIds.map(id => audio.read(id, profile))));
  const [remove, change, keep] = initial.lineIds;
  assert.notDeepEqual(await audio.read(remove, profile), await audio.read(change, profile));
  restart();
  assert.deepEqual((await status()).audioReady, initial.lineIds);
  assert.match(await (await play()).text(), /"type":"done"/);
  assert.equal(calls.length, 3);

  const edited = await edit(initial, { lines: [{ text: 'Hold.' }, { id: change, text: 'Changed.' }, { id: keep, text: 'Keep.' }] });
  assert.equal(edited.lineIds[2], keep);
  assert.deepEqual(edited.audioReady, [keep]);
  assert.equal(await audio.read(remove, profile), null);
  assert.equal(await audio.read(change, profile), null);
  let release;
  delayed = new Promise((resolve) => { release = resolve; });
  const streaming = await play();
  const events = readServerSentData(streaming.body)[Symbol.asyncIterator]();
  while (true) {
    const event = await events.next();
    assert.equal(event.done, false);
    const data = JSON.parse(event.value);
    if (data.type === 'progress' && data.index === 0 && data.state === 'requested') break;
  }
  const during = await edit(edited, { lines: [{ id: edited.lineIds[1], text: 'Changed.' }, { id: keep, text: 'Keep.' }] });
  release();
  while (!(await events.next()).done) { /* finish the original playback */ }
  assert.equal(await audio.read(edited.lineIds[0], profile), null);
  assert.deepEqual((await status()).audioReady, during.lineIds);
  assert.deepEqual(calls.slice(3).sort(), ['Changed.', 'Hold.']);

  const cleared = await edit(during, { clearAudioId: keep });
  assert.deepEqual(cleared.sentences, during.sentences);
  assert.deepEqual(cleared.audioReady, [during.lineIds[0]]);
  assert.equal(await audio.read(keep, profile), null);
  const jump = (id, scriptRevision = cleared.scriptRevision) =>
    request('/speech', { details: true, progress: true, fromLine: { id, scriptRevision } });
  assert.equal((await jump('bad')).status, 400);
  assert.match(await (await jump(keep)).text(), /"code":"changed"/, 'removed line id');
  assert.match(await (await jump(cleared.lineIds[0], randomUUID())).text(), /"code":"changed"/);
  assert.equal(calls.length, 5);
  const uncached = [];
  for await (const data of readServerSentData((await jump(cleared.lineIds[1])).body)) uncached.push(JSON.parse(data));
  assert.deepEqual(uncached.filter(e => e.state === 'requested').map(e => e.index), [1]);
  assert.deepEqual(uncached.filter(e => e.type === 'audio').map(e => Buffer.from(e.data, 'base64')),
    [await audio.read(cleared.lineIds[1], profile)]);
  assert.equal(uncached.at(-1).type, 'done');
  assert.deepEqual(calls.slice(5), ['Keep.']);
  const [selected] = cleared.lineIds;
  const reordered = await edit(cleared, { lines: [
    { text: 'Earlier.' }, { id: selected, text: 'Changed.' }, { text: 'Next.' }, { text: 'Last.' },
  ] });
  const jumped = [];
  for await (const data of readServerSentData((await jump(selected, reordered.scriptRevision)).body)) jumped.push(JSON.parse(data));
  assert.deepEqual(jumped[0].script.sentences, reordered.sentences);
  assert.deepEqual(calls.slice(6), ['Next.', 'Last.', 'Earlier.']);
  assert.deepEqual(jumped.filter(e => e.state === 'requested').map(e => e.index), [2, 3, 0]);
  assert.deepEqual(jumped.filter(e => e.type === 'audio').map(e => Buffer.from(e.data, 'base64')),
    await Promise.all(reordered.lineIds.slice(1).map(id => audio.read(id, profile))));
  assert.equal(jumped.filter(e => e.type === 'chunk').length, 3);
  assert.equal(jumped.at(-1).type, 'done');
  assert.deepEqual((await status()).audioReady, reordered.lineIds);
  const withoutAudio = await edit(reordered, { lines: reordered.sentences.map((text, index) =>
    index === 1 ? { text } : { text, id: reordered.lineIds[index] }) });
  assert.deepEqual(withoutAudio.sentences, reordered.sentences);
  assert.deepEqual(withoutAudio.audioReady, reordered.lineIds.filter((_, index) => index !== 1));
  assert.equal(await audio.read(selected, profile), null);
  assert.equal((await request('/speech/script', { scriptRevision: during.scriptRevision, clearAudioId: keep }, 'PUT')).status, 409);
  assert.equal((await request('/ocr/page', undefined, 'DELETE')).status, 204);
  assert.equal(await ocr.getCachedPage(input.folder, input.filename, 0), null);
  assert.equal(await audio.read(during.lineIds[0], profile), null);
});

test('an uncached selection gets first audio before later gaps and earlier cache fills', async () => {
  const requests = [];
  const output = [];
  const endpoint = { baseUrl: 'http://fixture/v1', model: 'qwen3-tts-1.7b-base', voice: 'sample' };
  const cache = {
    read: async index => index === 2 ? Buffer.from('Ready') : null,
    write: async () => {},
  };
  await streamPageSpeech(['Earlier', 'Selected', 'Ready', 'Later'], endpoint, async (_, init) => {
    const { input, priority } = JSON.parse(init.body);
    requests.push([input, priority]);
    return new Response(input, { headers: { 'content-type': 'audio/mpeg' } });
  }, new AbortController().signal, chunk => output.push(chunk.toString()), undefined, undefined, cache,
  { index: 1, audio: null, cached: index => index === 2 });
  assert.deepEqual(requests, [['Selected', 'first_audio'], ['Later', undefined], ['Earlier', undefined]]);
  assert.deepEqual(output, ['Selected', 'Ready', 'Later']);
});

test('the three opening sentences finish before follow-up synthesis and failures cancel siblings', { timeout: 6000 }, async () => {
  const words = ['First.', 'Second.', 'Third.', 'Fourth.', 'Fifth.'];
  const endpoint = { baseUrl: 'http://fixture/v1', model: 'qwen3-tts-1.7b-base', voice: 'sample' };
  const requests = new Map();
  const signals = [];
  const request = async (_url, init) => {
    if (init.method === 'GET') return new Response(null, { status: 404 });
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
  const progress = [];
  const result = streamPageSpeech(words, endpoint, request, new AbortController().signal,
    (chunk) => bytes.push(...chunk), () => boundaries.push(bytes.length), ({ index, state }) => progress.push([index, state]));
  assert.deepEqual([...requests.keys()], words.slice(0, 1));
  while (requests.size < 3) await delay(10);
  assert.deepEqual([...requests.keys()], words.slice(0, 3));
  send(2);
  send(1);
  send(0, false);
  await turn();
  assert.deepEqual(bytes, [1]);
  while (requests.size < 5) await delay(5);
  assert.deepEqual(progress.slice(0, 5), [[0, 'requested'], [1, 'requested'], [2, 'requested'], [2, 'received'], [1, 'received']]);
  assert.deepEqual(bytes, [1]);
  send(4);
  send(3);
  requests.get(words[0]).close();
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

test('concurrent pages share voice slots and time each synthesis request separately', { timeout: 5000 }, async (t) => {
  const deadlines = [];
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms) => { deadlines.push(ms); return timeout(ms); });
  const words = Array.from({ length: 8 }, (_, index) => `Sentence ${index}.`);
  const active = new Map();
  let maximum = 0;
  const request = async (_url, init) => {
    assert.equal(init.method, 'POST');
    const { input } = JSON.parse(init.body);
    const index = words.indexOf(input);
    return new Response(new ReadableStream({ start(controller) {
      active.set(index, controller);
      maximum = Math.max(maximum, active.size);
    } }), { headers: { 'content-type': 'audio/mpeg' } });
  };
  function finish(index) {
    const stream = active.get(index);
    stream.enqueue(new Uint8Array([index]));
    stream.close();
    active.delete(index);
  }
  const endpoint = { baseUrl: 'http://fixture/v1', model: 'omnivoice', voice: 'sample', requestQueue: new AiModelQueue(2), timeoutMs: 300_000 };
  const signal = new AbortController().signal;
  const [first, second] = [[], []];
  const results = Promise.all([
    streamPageSpeech(words.slice(0, 4), endpoint, request, signal, (chunk) => first.push(...chunk)),
    streamPageSpeech(words.slice(4), endpoint, request, signal, (chunk) => second.push(...chunk)),
  ]);
  assert.deepEqual([...active.keys()], [0, 1]);
  assert.deepEqual(deadlines, [300_000, 300_000]);
  finish(1);
  while (!active.has(4)) await delay(5);
  assert.deepEqual([...active.keys()], [0, 4]);
  for (let completed = 1; completed < words.length; completed++) {
    while (!active.size) await delay(5);
    finish([...active.keys()].at(-1));
    await delay(0);
  }
  await results;
  assert.deepEqual(first, [0, 1, 2, 3]);
  assert.deepEqual(second, [4, 5, 6, 7]);
  assert.equal(maximum, 2);
  assert.deepEqual(deadlines, Array(words.length).fill(300_000));
});

test('a replacement stream drops both queued and active synthesis without resetting unrelated requests', { timeout: 5000 }, async () => {
  const queue = new AiModelQueue(2);
  const other = Promise.withResolvers();
  const busy = queue.run({}, () => other.promise);
  const endpoint = { requestQueue: queue, baseUrl: 'http://fixture/v1', model: 'voice', voice: 'sample' };
  const previous = new AbortController();
  const started = [];
  const request = async (_url, { body, signal }) => {
    started.push(JSON.parse(body).input);
    if (started.length === 1) return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    return new Response(Buffer.from('new'), { headers: { 'content-type': 'audio/mpeg' } });
  };
  const old = assert.rejects(streamPageSpeech(['old', 'queued', 'later'], endpoint, request, previous.signal, () => {}),
    { name: 'AbortError' });
  assert.equal(queue.waiting, 1);
  previous.abort();
  assert.equal(queue.waiting, 0);
  const output = [];
  const cache = { read: async () => null, write: async () => {} };
  await streamPageSpeech(['A', 'B', 'C'], endpoint, request, new AbortController().signal, data => output.push(data.toString()),
    undefined, undefined, cache, { index: 1, audio: Buffer.from('B'), cached: i => i < 2 });
  await old;
  assert.deepEqual(started, ['old', 'C']);
  assert.deepEqual(output, ['B', 'new']);
  assert.equal(queue.idle, false);
  other.resolve();
  await busy;
});

async function setupPreparation(t) {
  const calls = [];
  t.after(pageOcrModel.close);
  t.mock.method(globalThis, 'fetch', async (url, { signal, body }) => {
    if (url.endsWith('/script/status')) return Response.json({ sentences: null, scriptRevision: null });
    if (!url.includes('/speech')) return Response.json({
      text: 'Read this.', revision, pageIndex: 0, source: 'text-layer', cached: true, durationMs: 1, pageCount: 1,
    });
    const reply = Promise.withResolvers();
    calls.push({ url, signal, reply, input: JSON.parse(body) });
    signal.addEventListener('abort', () => reply.reject(signal.reason), { once: true });
    return reply.promise;
  });
  pageOcrModel.open(input.folder, input.filename, 1, 1);
  pageOcrModel.selectTab('speech');
  await new Promise(setImmediate);
  assert.equal(pageSpeechScriptModel.getHasScript(), false);
  return calls;
}

test('read aloud joins manual generation once and uses its saved revision', async t => {
  const calls = await setupPreparation(t);
  const manual = pageOcrModel.generateSpeechScript();
  pageOcrModel.readAloud();
  pageOcrModel.readAloud();
  pageOcrModel.generateSpeechScript();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/speech\/script$/);
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(pageSpeechModel.getAwaitingScript(), true);
  const scriptRevision = randomUUID();
  calls[0].reply.resolve(Response.json({ sentences, scriptRevision, cached: false }));
  await manual;
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /\/speech$/);
  assert.equal(calls[1].input.expectedScriptRevision, scriptRevision);
  assert.equal(calls[1].input.fromLine, undefined);
});

test('stopping while waiting keeps the manual script without starting audio', async t => {
  const calls = await setupPreparation(t);
  const manual = pageOcrModel.generateSpeechScript();
  pageOcrModel.readAloud();
  pageOcrModel.stopSpeech();
  assert.equal(calls[0].signal.aborted, false);
  calls[0].reply.resolve(Response.json({ sentences, scriptRevision: randomUUID(), cached: false }));
  await manual;
  assert.equal(pageSpeechScriptModel.getHasScript(), true);
  assert.equal(pageSpeechModel.state.status, 'idle');
  assert.equal(calls.length, 1);
});

test('automatic preparation blocks duplicates and a failed manual script never triggers a retry', async t => {
  const calls = await setupPreparation(t);
  pageOcrModel.readAloud();
  pageOcrModel.generateSpeechScript();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/speech$/);
  assert.equal(pageSpeechModel.getAwaitingScript(), true);
  assert.equal(pageSpeechModel.receivingAudio, false);
  pageOcrModel.stopSpeech();
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(pageSpeechModel.getAwaitingScript(), false);

  const manual = pageOcrModel.generateSpeechScript();
  assert.equal(pageSpeechScriptModel.locked, false);
  pageOcrModel.readAloud();
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /\/speech\/script$/);
  calls[1].reply.resolve(Response.json({ code: 'llm_unavailable' }, { status: 503 }));
  await manual;
  assert.equal(calls.length, 2);
  assert.equal(pageSpeechScriptModel.error, 'llm_unavailable');
  assert.equal(pageSpeechModel.state.status, 'idle');
  pageOcrModel.readAloud();
  calls[2].reply.resolve(Response.json({ code: 'llm_unavailable' }, { status: 503 }));
  await new Promise(setImmediate);
  assert.equal(pageSpeechModel.getAwaitingScript(), false);
  assert.equal(pageSpeechModel.state.error, 'llm_unavailable');
  const retry = pageOcrModel.generateSpeechScript();
  const lineIds = sentences.map(() => randomUUID());
  const scriptRevision = randomUUID();
  calls[3].reply.resolve(Response.json({ sentences, lineIds, audioReady: [], scriptRevision, cached: false }));
  await retry;
  assert.equal(pageSpeechScriptModel.getHasScript(), true);
  assert.equal(pageSpeechModel.state.status, 'idle');
  assert.equal(calls.length, 4);
  pageOcrModel.readAloud(undefined, lineIds[1]);
  assert.deepEqual(calls[4].input.fromLine, { id: lineIds[1], scriptRevision });
  pageOcrModel.readAloud(undefined, lineIds[0]);
  assert.equal(calls[4].signal.aborted, true);
  assert.deepEqual(calls[5].input.fromLine, { id: lineIds[0], scriptRevision });
});

function mockPlayback(t) {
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
        buffer.buffered = { length: 1, end: () => appends.length * 0.4 };
        queueMicrotask(() => buffer.dispatchEvent(new Event('updateend')));
      };
      return buffer;
    }
    endOfStream() {}
  };
  globalThis.Audio = class {
    currentTime = 0;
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
  return { appends, send, get audio() { return audio; }, get body() { return body; }, get signal() { return signal; } };
}

test('selecting a pending or requested line replaces the queue and waits for one complete sentence', async t => {
  const mock = mockPlayback(t);
  const lineIds = Array.from({ length: 5 }, () => randomUUID());
  const scriptRevision = randomUUID();
  const script = { scriptRevision, lineIds, sentences: ['A', 'B', 'C', 'D', 'E'], cached: true, audioReady: [] };
  const jump = index => pageSpeechModel.start({ ...input, fromLine: { id: lineIds[index], scriptRevision } });
  const pending = jump(1);
  const old = mock.signal;
  mock.send({ type: 'script', script });
  mock.send({ type: 'progress', index: 2, state: 'requested' });
  await new Promise(setImmediate);
  assert.equal(pageSpeechModel.getLine(scriptRevision, 2).synthesis, 'requested');
  const requested = jump(2);
  assert.equal(old.aborted, true);
  mock.send({ type: 'script', script });
  mock.send({ type: 'audio', data: 'QUJD' });
  await new Promise(setImmediate);
  assert.equal(pageSpeechModel.state.status, 'preparing');
  mock.send({ type: 'chunk' });
  await new Promise(setImmediate);
  assert.equal(pageSpeechModel.getLine(scriptRevision, 2).playback, 'playing');
  pageSpeechModel.reset();
  await Promise.all([pending, requested]);
});

test('the browser model starts after buffering the opening three sentences', { timeout: 5000 }, async (t) => {
  const mock = mockPlayback(t);
  const { send, appends } = mock;
  const turn = () => new Promise(setImmediate);
  const loading = pageSpeechModel.start(input);
  assert.equal(pageSpeechModel.getAwaitingScript(), true);
  assert.equal(pageSpeechModel.audioProgress, undefined);
  const script = { sentences: ['First.', 'Second.', 'Third.', 'Fourth.'], scriptRevision: randomUUID(), cached: false };
  send({ type: 'script', script });
  await turn();
  assert.equal(pageSpeechModel.getAwaitingScript(), false);
  assert.deepEqual(pageSpeechModel.audioProgress, { received: 0, total: 4 });
  send({ type: 'progress', index: 0, state: 'requested' });
  send({ type: 'progress', index: 1, state: 'requested' });
  send({ type: 'progress', index: 1, state: 'received' });
  send({ type: 'audio', data: 'IDg=' });
  await turn();
  assert.equal(pageSpeechModel.state.status, 'preparing');
  assert.deepEqual(pageSpeechModel.getLine(script.scriptRevision, 0), { synthesis: 'requested', playback: undefined });
  assert.deepEqual(pageSpeechModel.getLine(script.scriptRevision, 1), { synthesis: 'received', playback: undefined });
  send({ type: 'audio', data: 'QUJD' });
  await turn();
  assert.deepEqual(pageSpeechModel.script, script);
  assert.deepEqual(appends, [[32, 56], [65, 66, 67]]);
  assert.equal(pageSpeechModel.state.status, 'preparing');
  assert.equal(pageSpeechModel.receivingAudio, true);
  assert.equal(pageSpeechModel.getLine(script.scriptRevision, 0).playback, undefined);
  send({ type: 'chunk' });
  await turn();
  assert.deepEqual(pageSpeechModel.audioProgress, { received: 2, total: 4 });
  send({ type: 'audio', data: 'IDg=' });
  send({ type: 'chunk' });
  send({ type: 'progress', index: 2, state: 'received' });
  send({ type: 'progress', index: 3, state: 'requested' });
  send({ type: 'audio', data: 'IDg=' });
  await turn();
  assert.equal(pageSpeechModel.state.status, 'preparing', 'synthesis and partial audio do not complete the opening buffer');
  send({ type: 'chunk' });
  await turn();
  assert.equal(pageSpeechModel.state.status, 'playing');
  assert.equal(pageSpeechModel.playingPage(input.folder, input.filename), 1);
  assert.equal(pageSpeechModel.playingPage('Other', input.filename), undefined);
  assert.equal(pageSpeechModel.getLine(script.scriptRevision, 0).playback, 'playing');
  assert.deepEqual(pageSpeechModel.getLine(script.scriptRevision, 3), { synthesis: 'requested', playback: undefined });
  assert.equal(pageSpeechModel.receivingAudio, true);
  const { audio, body } = mock;
  audio.currentTime = 0.9;
  audio.ontimeupdate();
  assert.equal(pageSpeechModel.getLine(script.scriptRevision, 0).playback, 'played');
  assert.equal(pageSpeechModel.getLine(script.scriptRevision, 1).playback, 'playing');
  pageSpeechModel.pause();
  assert.equal(pageSpeechModel.playingPage(input.folder, input.filename), undefined);
  assert.equal(pageSpeechModel.getLine(script.scriptRevision, 1).playback, 'paused');
  send({ type: 'audio', data: 'IDg=' });
  send({ type: 'chunk' });
  send({ type: 'done' });
  body.close();
  await loading;
  assert.equal(pageSpeechModel.state.status, 'paused');
  assert.equal(pageSpeechModel.receivingAudio, false);
  await pageSpeechModel.start(input);
  assert.equal(pageSpeechModel.state.status, 'playing');
  pageSpeechModel.stop();
  assert.equal(pageSpeechModel.state.status, 'ready');
  assert.equal(pageSpeechModel.getLine(script.scriptRevision, 1).playback, undefined);
});

test('volume and rate apply live and survive pauses, cached jumps and prefetch without restarting playback', async t => {
  const model = new pageSpeechModel.constructor();
  const mock = mockPlayback(t);
  t.after(() => model.reset());
  const id = randomUUID();
  const script = { sentences: ['A'], scriptRevision: randomUUID(), lineIds: [id], audioReady: [id], cached: true };
  const complete = () => {
    mock.send({ type: 'script', script });
    mock.send({ type: 'audio', data: 'QUJD' });
    mock.send({ type: 'chunk' });
    mock.send({ type: 'done' });
    mock.body.close();
  };
  const settings = audio => [audio.volume, audio.playbackRate, audio.defaultPlaybackRate];
  assert.deepEqual([model.getVolume(), model.getRate()], [100, 1]);
  model.setVolume(36);
  model.changeRate(-1);
  const first = model.start(input);
  complete();
  await first;
  const current = mock.audio;
  assert.deepEqual(settings(current), [0.36, 0.9, 0.9]);
  current.currentTime = 0.2;
  const version = model.getVersion();
  const lines = model.getLineVersion();
  model.setVolume(0);
  model.changeRate(1);
  assert.deepEqual(settings(current), [0, 1, 1]);
  assert.equal(current.currentTime, 0.2);
  assert.equal(current.paused, false);
  assert.equal(mock.signal.aborted, false);
  assert.equal(model.getVersion(), version);
  assert.equal(model.getLineVersion(), lines);
  const next = { ...input, pageIndex: 1 };
  model.prefetch(next);
  complete();
  await new Promise(setImmediate);
  const prepared = mock.audio;
  assert.notEqual(prepared, current);
  model.pause();
  model.setVolume(55);
  model.changeRate(1);
  assert.equal(current.paused, true);
  assert.deepEqual(settings(current), [0.55, 1.1, 1.1]);
  assert.deepEqual(settings(prepared), settings(current));
  await model.start(next);
  assert.equal(prepared.paused, false);
  const jump = model.start({ ...next, fromLine: { id, scriptRevision: script.scriptRevision } });
  complete();
  await jump;
  assert.deepEqual(settings(mock.audio), [0.55, 1.1, 1.1]);
  for (let i = 0; i < 20; i++) model.changeRate(1);
  model.setVolume(101);
  assert.deepEqual(settings(mock.audio), [1, 2, 2]);
  for (let i = 0; i < 20; i++) model.changeRate(-1);
  model.setVolume(-1);
  assert.deepEqual(settings(mock.audio), [0, 0.5, 0.5]);
});

test('green line clicks rebuild the queue, start with one line and keep absolute playback positions', async t => {
  const mock = mockPlayback(t);
  const turn = () => new Promise(setImmediate);
  const lineIds = Array.from({ length: 5 }, () => randomUUID());
  const scriptRevision = randomUUID();
  const script = { scriptRevision, lineIds, sentences: ['A', 'B', 'C', 'D', 'E'], cached: true, audioReady: lineIds.slice(1, 3) };
  const jump = index => pageSpeechModel.start({ ...input, fromLine: { id: lineIds[index], scriptRevision } });
  const playback = index => pageSpeechModel.getLine(scriptRevision, index).playback;
  const sendLine = () => { mock.send({ type: 'audio', data: 'QUJD' }); mock.send({ type: 'chunk' }); };
  const old = pageSpeechModel.start(input);
  const oldSignal = mock.signal;
  mock.send({ type: 'script', script });
  sendLine(); sendLine(); sendLine();
  await turn();
  const oldAudio = mock.audio;
  assert.equal(playback(0), 'playing');
  pageSpeechModel.prefetch({ ...input, pageIndex: 1 });
  const nextSignal = mock.signal;
  const first = jump(1);
  const firstSignal = mock.signal;
  assert.ok(oldSignal.aborted && nextSignal.aborted && oldAudio.paused);
  assert.equal(oldAudio.onended, null);
  mock.send({ type: 'script', script });
  sendLine();
  await turn();
  assert.equal(playback(1), 'playing');
  const second = jump(2);
  const secondSignal = mock.signal;
  const last = jump(2);
  assert.ok(firstSignal.aborted && secondSignal.aborted);
  mock.send({ type: 'script', script });
  sendLine();
  await turn();
  assert.equal(playback(0), undefined);
  assert.equal(playback(1), undefined);
  assert.equal(playback(2), 'playing');
  assert.equal(pageSpeechModel.getLine(scriptRevision, 3).synthesis, 'pending');
  const end = mock.appends.length * 0.4;
  mock.audio.currentTime = end;
  mock.audio.ontimeupdate();
  assert.equal(playback(3), undefined);
  assert.equal(mock.audio.paused, false);
  sendLine();
  await turn();
  assert.equal(playback(3), 'playing');
  pageSpeechModel.pause();
  assert.equal(playback(3), 'paused');
  const pausedSignal = mock.signal;
  const restart = jump(1);
  assert.ok(pausedSignal.aborted);
  mock.send({ type: 'script', script });
  sendLine(); sendLine(); sendLine(); sendLine();
  await turn();
  assert.equal(playback(1), 'playing');
  assert.equal(pageSpeechModel.receivingAudio, false, 'the earlier cache fill must not delay the end of playback');
  mock.send({ type: 'progress', index: 0, state: 'received' });
  mock.send({ type: 'done' });
  mock.body.close();
  await Promise.all([old, first, second, last, restart]);
  assert.equal(playback(0), undefined);
  assert.equal(playback(1), 'playing');
  assert.equal(pageSpeechModel.getLine(scriptRevision, 0).synthesis, 'received');
});

test('script repairs spacing, drops the final printed folio and rejects altered words or punctuation', () => {
  const body = '생성할 수 있다.이러한 업데이트와  반복 과정이다 .\n대형 모델연구는 중요하다.비즈니스가 바뀐다.';
  const expected = ['생성할 수 있다.', '이러한 업데이트와 반복 과정이다.', '대형 모델연구는 중요하다.', '비즈니스가 바뀐다.'];
  for (const footer of ['210 Difusion Model:생성형 AI 모델의 이론과 응용', '210 ___ Diffusion Model: 생성형 AI 모델의 이론과 응용', 'Diffusion Model: 생성형 AI 모델의 이론과 응용 210', '8장 확산 모델링의 미래- GPT와 대형 모델 215']) {
    assert.deepEqual(pageSpeechCandidates(body + '\n' + footer), expected);
  }
  assert.deepEqual(pageSpeechCandidates('512개이며,문맥은 1,024이다.'), ['512개이며, 문맥은 1,024이다.']);
  assert.deepEqual(pageSpeechCandidates('본문이다.\n210 개의 데이터가 있다.'), ['본문이다.', '210 개의 데이터가 있다.']);
  assert.deepEqual(readPageSpeechSelection(JSON.stringify({ sentences: [1, 2, 3, 4], spacing: {
    1: '삭제', 2: '이러한 업데이트와 반복 과정이다!', 3: '대형 모델 연구는 중요하다.',
  } }), expected), [expected[0], expected[1], '대형 모델 연구는 중요하다.', expected[3]]);
});
