import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import express from 'express';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Agent, fetch as undiciFetch } from 'undici';
import { answerBookQuestion } from '../../../packages/pdfit/dist/server/book-bot/answer.js';
import { createBookBotRouter } from '../../../packages/pdfit/dist/server/book-bot/router.js';
import { createBotScanQueue, sessionKey } from '../../../packages/pdfit/dist/server/book-bot/scanQueue.js';
import { createBookBotLibraryTools } from '../../../packages/pdfit/dist/server/book-bot/libraryTools.js';
import { buildOutlineFromSavedOcr } from '../../../packages/pdfit/dist/server/book-bot/outlineOcr.js';
import { runBookAgent } from '../../../packages/pdfit/dist/server/book-bot/agent.js';
import { parseBookBotStreamEvent } from '../../../packages/pdfit/dist/common/protocol/book-bot/index.js';
import { readServerSentData } from '../../../packages/pdfit/dist/common/protocol/server-sent-data.js';
import { EmbeddingClient } from '../../../packages/pdfit/dist/server/embedding/client.js';
import { AiModelQueue } from '../../../packages/pdfit/dist/server/services/aiModelQueue.js';
import { bookBotPromptTokenCounter } from '../../../packages/pdfit/dist/server/book-bot/promptTokens.js';
import { createVisionBackoff, recognizeImageText } from '../../../packages/pdfit/dist/server/ocr/visionOcr.js';
import { createOpenAiCompatibleTagSuggestionProvider, createTagSuggestionProviderFromEnvironment } from '../../../packages/pdfit/dist/server/services/tagSuggestion.js';
import { AiModelRequestError, streamAiCompletion } from '../../../packages/pdfit/dist/server/services/aiModelRequest.js';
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

test('a prepared Bot write stops a scan in the same tool batch', async () => {
  const book = { folder: 'Fixture', filename: 'Book.pdf' };
  const store = { markEditApplied() {} };
  let scans = 0;
  const libraryTools = createBookBotLibraryTools({
    ocr: { pdfPageCount: async () => 4 }, requestScan: async () => { scans++; return 'queued'; },
    edits: { supports: { comment: true }, prepare: async (_book, change) => ({ change }) },
  }, store, book, 'Book', 'Add a comment on page 2.', null, 'document');
  const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
  const messages = [{ role: 'system', content: 'Fixture' }, { role: 'user', content: 'Add a comment on page 2.' }];
  await runBookAgent({ messages, libraryTools, book, store, fits: () => true, countMaterial: () => 0,
    complete: async (_messages, canUseTools) => canUseTools ? { content: '', toolCalls: [
      call('edit', 'book_comment', { action: 'create', page: 2, body: 'Reader note' }),
      call('scan', 'pdf_page', { action: 'scan', page: 2 }),
    ] } : { content: 'Reader note prepared.', toolCalls: [] },
  });
  assert.equal(scans, 0);
  assert.equal(libraryTools.preparedEdit.change.body, 'Reader note');
  assert.deepEqual(JSON.parse(messages.at(-1).content), { error: 'skipped_after_write' });
});

test('restored scan jobs notify their originating sessions, including failed scans behind an active turn', { timeout: 5000 }, async () => {
  const book = { folder: 'fixture', filename: 'manual.pdf' };
  const active = { ...book, session: 'active', id: 'first', page: 2, revision: 'before', question: 'Scan page 2', ok: null };
  const finished = { ...active, session: 'idle', id: 'second', page: 3, ok: true };
  const turns = new Map([['active', []], ['idle', []]]);
  const idleDone = Promise.withResolvers();
  const activeDone = Promise.withResolvers();
  const completed = [];
  const busy = new Set([sessionKey(book, active.session)]);
  const queue = createBotScanQueue({
    resolveModel: async () => null, pageEdits: {}, library: { ocr: { recognizePage: async () => { throw Error('scan failed'); } } },
    store: {
      scanJobs: {
        pending: async () => [active, finished], completed: async (id, ok) => completed.push([id, ok]),
        finish: async id => (id === 'first' ? activeDone : idleDone).resolve(),
      },
      get: async (_book, id) => ({ id, turns: turns.get(id) }), source: async () => null,
      saveTurn: async (_book, id, revision, turn) => { assert.equal(turns.get(id).length, revision); turns.get(id).push(turn); return { id }; },
    },
  }, busy, () => {});
  await idleDone.promise;
  assert.deepEqual(completed, [['first', false]]);
  assert.deepEqual(turns.get('idle').map(t => t.scanNotice), [{ page: 3, ok: true }]);
  assert.deepEqual(turns.get('active'), []);
  busy.delete(sessionKey(book, active.session));
  queue.drain(sessionKey(book, active.session));
  await activeDone.promise;
  assert.deepEqual(turns.get('active').map(t => t.scanNotice), [{ page: 2, ok: false }]);
});

test('Bot uses authoritative indexed OCR, ignores stale catalog rows, and aligns saved outline destinations', async () => {
  const book = { folder: 'fixture', filename: 'manual.pdf' };
  const titles = ['Start here with this chapter', 'Second section', 'Closing remarks', 'Ambiguous', 'Not scanned'];
  const outline = titles.map((title, i) => ({ key: String(i), title, depth: 0, page: i === 4 ? 8 : null }));
  const pages = ['Contents\nStart here with this chapter 1\nSecond section 2\nClosing remarks 3', 'Start\nhere\nwith\nthis\nchapter', 'Text on the second printed page\n2',
    'Closing remarks\n3', 'Ambiguous', 'Ambiguous'];
  let catalogReads = 0;
  const store = { markEditApplied() {}, pages: async (target, [{ first, last }]) => {
    catalogReads += 1;
    assert.deepEqual(target, book);
    return [...pages, 'Stale catalog text 14'].map((text, i) => ({ page: i + 1, text })).filter(row => row.page >= first && row.page <= last);
  } };
  const tools = createBookBotLibraryTools({
    ocr: { pdfPageCount: async () => 8, getCachedPage: async (_folder, _filename, index) =>
      pages[index] ? { source: 'ocr-search-index', text: pages[index] } : null },
    edits: { supports: { outline: true, index: true }, prepare: async (_book, change) => ({ change }) },
  }, store, book, 'Manual', 'Update the outline', outline, 'rev');
  const page = await tools.invoke('pdf_page', { action: 'ocr', page: 2, offset: 6 });
  assert.equal(page.source, 'ocr-search-index');
  assert.equal(page.text, 'here\nwith\nthis\nchapter');
  assert.equal((await tools.invoke('pdf_page', { action: 'ocr', page: 7 })).status, 'no_saved_ocr');
  assert.deepEqual(await tools.invoke('book_index', { action: 'import_ocr', pdfPages: [7] }), { error: 'missing_page_ocr', page: 7 });
  assert.equal(catalogReads, 0, 'a text-source miss must not read the lagging catalog');
  pages.push('No matching heading here');
  const result = await tools.invoke('align_outline_pages_from_ocr', {});
  assert.deepEqual(result, { status: 'queued_for_save', scannedPages: 8, outlineRows: 5, matched: 3, changed: 3, unresolved: 2 });
  assert.deepEqual(tools.preparedEdit.change.entries, outline.map((row, i) => ({ ...row, page: [2, 3, 4, null, 8][i] })));
  assert.equal((await tools.invoke('align_outline_pages_from_ocr', {})).error, 'only_one_edit_per_turn');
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

test('the reported follow-up imports the four saved OCR pages with no model call', async () => {
  const book = { folder: 'Fixture', filename: 'Manual.pdf' };
  const store = { markEditApplied() {} };
  const pages = ['찾아보기\n문맥 24, 29', '문맥 32\n에이전트 18', '저장 33', '복구 77'];
  const reads = [];
  const libraryTools = createBookBotLibraryTools({
    ocr: { pdfPageCount: async () => 404, getCachedPage: async (_folder, _filename, index) => {
      reads.push(index + 1);
      return pages[index - 400] ? { text: pages[index - 400] } : null;
    } },
    edits: { supports: { index: true }, prepare: async (_book, change) => ({ change }) },
  }, store, book, 'Manual', '', null, 'rev');
  const common = { model: { model: 'fixture', baseUrl: 'http://127.0.0.1/v1' }, book, source: { title: 'Manual' },
    store, libraryTools, turns: [{ question: '인덱스를 구성하라', answer: 'OCR 쪽 번호를 알려주세요.' }], historySummary: null,
    request: async () => assert.fail('An explicit saved OCR import should skip the model') };
  const parts = [];
  const result = await answerBookQuestion({ ...common, question: '401,402,403,404 페이지의 ocr을 이용해서 인덱스를 구성해',
    onPart: part => parts.push(part) });
  assert.deepEqual(reads, [401, 402, 403, 404]);
  assert.deepEqual(libraryTools.preparedEdit.change.entries, [
    { term: '문맥', pages: [24, 29, 32] }, { term: '에이전트', pages: [18] }, { term: '저장', pages: [33] }, { term: '복구', pages: [77] },
  ]);
  assert.equal(result.title, null);
  assert.match(result.answer, /찾아보기 항목 4개/);
  assert.deepEqual(parts.map(part => part.status ?? part.kind), ['running', 'prepared', 'text']);
  assert.deepEqual(JSON.parse(parts[1].arguments), { action: 'import_ocr', pdfPages: [401, 402, 403, 404] });
  libraryTools.discardEdit();

  for (const [question, answer] of [
    ['PDF 400~404쪽의 저장 OCR로 찾아보기를 만들어 줘.', /PDF 400쪽에 저장된 OCR이 없습니다/],
    ['Build an index from saved OCR on PDF pages 401–405.', /PDF page 405 is out of range/],
  ]) {
    assert.match((await answerBookQuestion({ ...common, question })).answer, answer);
    assert.equal(libraryTools.preparedEdit, undefined);
  }
  const quoted = await answerBookQuestion({ ...common, question: '“PDF 401쪽의 OCR로 찾아보기를 만들어”라는 문장을 번역해 줘.',
    request: modelReply('Translation only.') });
  assert.equal(quoted.answer, 'Translation only.');
  assert.equal(libraryTools.preparedEdit, undefined);
});

test('the reported OCR outline request saves one staged outline across page batches without a model round', async () => {
  const book = { folder: 'Fixture', filename: 'Manual.pdf' };
  const question = 'ocr스캔이 다 되어간다. 이를 기반으로 목차를 생성하고 적합한 페이지를 할당하라';
  const pages = [
    { page: 5, text: '제1장\n시작하기\n1.1 준비 사항' },
    { page: 33, text: '제1장 시작하기\n1.2 설정\n2.0 버전이 도입됐다.' },
    { page: 40, text: '제2장 배포\n2.1 실행하기' },
  ];
  const outline = [{ key: '0', title: 'Existing', depth: 0, page: 1 }];
  const ranges = [];
  const store = { markEditApplied() {}, pages: async (target, [{ first, last }]) => {
    assert.deepEqual(target, book);
    ranges.push([first, last]);
    return pages.filter(({ page }) => page >= first && page <= last);
  } };
  const libraryTools = createBookBotLibraryTools({
    ocr: { pdfPageCount: async () => 40, readPdfOutline() { assert.fail('PDF outline fallback used'); } },
    edits: { supports: { outline: true }, prepare: async (_book, change) => ({ change }) },
  }, store, book, 'Manual', question, outline, 'revision');
  const parts = [];
  const answer = await answerBookQuestion({ model: { model: 'fixture', baseUrl: 'http://127.0.0.1/v1' },
    book, source: { title: 'Manual', outline }, question, store, libraryTools, turns: [], historySummary: null,
    request: async () => assert.fail('The outline should be built from saved OCR'), onPart: part => parts.push(part) });
  assert.deepEqual(ranges, [[1, 32], [33, 40]]);
  assert.deepEqual(libraryTools.preparedEdit.change.entries.map(({ title, depth, page }) => [title, depth, page]), [
    ['제1장 시작하기', 0, 5], ['1.1 준비 사항', 1, 5], ['1.2 설정', 1, 33], ['제2장 배포', 0, 40], ['2.1 실행하기', 1, 40],
  ]);
  assert.match(answer.answer, /5개 항목.*5개에 PDF 쪽.*40쪽 중 3쪽/);
  assert.deepEqual(parts.map(part => part.status ?? part.kind), ['running', 'prepared', 'text']);
  libraryTools.discardEdit();
  pages.splice(0);
  const empty = await libraryTools.invoke('regenerate_book_outline', { source: 'ocr' });
  assert.equal(empty.error, 'no_linked_outline_entries');
  assert.equal(libraryTools.preparedEdit, undefined);
});

test('a standalone request to fix unspecified outline numbers asks which field before any model call', async () => {
  const book = { folder: 'fixture', filename: 'manual.pdf' };
  const outline = [{ key: '0', title: 'Example heading', page: 2, depth: 0 }];
  const store = { markEditApplied() {} };
  const libraryTools = createBookBotLibraryTools({
    ocr: {}, edits: { supports: { outline: true } },
  }, store, book, 'Manual', '', outline, 'rev');
  const common = {
    model: { model: 'fixture', baseUrl: 'http://127.0.0.1/v1' },
    book, source: { title: 'Manual', outline }, store, libraryTools, historySummary: null,
  };
  for (const question of ['목차 번호를 고쳐 줘.', '목차 번호가 이상해. 번호를 바로잡아 줘.']) {
    const parts = [];
    const reply = await answerBookQuestion({
      ...common, question, turns: [], onPart: part => parts.push(part),
      request: () => { throw new Error('A clarification should not call the model.'); },
    });
    assert.match(reply.answer, /장·절 번호.*PDF 쪽수/);
    assert.deepEqual(parts, [{ index: 0, kind: 'text', text: reply.answer }]);
    assert.deepEqual(reply.parts, parts);
  }
  for (const [question, turns] of [
    ['목차 번호를 고쳐 줘. 제목에 장·절 번호를 붙여 줘.', []],
    ['목차 번호를 고쳐 줘.', [{ question: '제목의 장·절 번호를 말하는 거야.', answer: '확인했습니다.' }]],
  ]) {
    const reply = await answerBookQuestion({ ...common, question, turns, request: modelReply('The model received the qualified request.') });
    assert.equal(reply.answer, 'The model received the qualified request.');
  }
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

function toolReply(name, args, id = 'call_1') {
  const input = JSON.stringify(args);
  const frame = (delta) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta }] }) + '\n\n';
  return new Response(frame({ content: 'I will look that up.' }) +
    frame({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: input.slice(0, 8) } }] }) +
    frame({ tool_calls: [{ index: 0, function: { arguments: input.slice(8) } }] }) +
    'data: {"choices":[{"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream' } });
}

const modelReply = (...pieces) => async (_url, init) => {
  assert.equal(JSON.parse(init.body).stream, true);
  return streamReply(...pieces);
};

test('Bot describes reset scope from the prepared change without a second model round', async () => {
  const book = { folder: 'Fixture', filename: 'Reset.pdf' };
  const outline = [{ key: '1', title: 'Chapter', depth: 0, page: 1 }];
  const store = { markEditApplied() {} };
  const services = { edits: { supports: { outline: true, 'index-reset': true }, prepare: async (_book, change) => ({ change }) } };
  for (const { question, tool, args, answer } of [
    { question: '현재 인덱스 데이터를 완전히 지우고 초기화해 줘.', tool: 'book_index', args: { action: 'reset' },
      answer: '현재 책의 찾아보기 항목과 페이지 연결을 비웁니다. 인쇄본 1쪽은 PDF 1쪽으로 돌아갑니다.' },
    { question: 'Reset this book’s table of contents.', tool: 'delete_book_outline', args: {},
      answer: 'Clearing this book’s table of contents.' },
  ]) {
    const libraryTools = createBookBotLibraryTools(services, store, book, 'Fixture', question, outline, 'revision');
    let requests = 0;
    const reply = await answerBookQuestion({
      model: { baseUrl: 'http://127.0.0.1/v1', model: 'fixture', contextTokens: 32768 },
      book, source: { title: 'Fixture', outline }, store, libraryTools, question, turns: [], historySummary: null,
      request: async () => { assert.equal(++requests, 1); return toolReply(tool, args); },
      onPart() {},
    });
    assert.equal(reply.answer, answer);
    assert.equal(reply.parts.find(part => part.kind === 'tool')?.status, 'prepared');
    assert.equal(reply.parts.at(-1)?.text, answer);
  }
});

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

  const visible = [];
  const turn = await answerBookQuestion({
    model: server, book: botBook, source: { title: 'Fixture', outline: null },
    store: {}, question: 'Question', turns: [], historySummary: null,
    request: (url, init) => (!JSON.parse(init.body).messages[1].content.startsWith('Book reference data (JSON)')
      ? modelReply('{"outlineKeys":[]}') : modelReply('TI', 'TLE: Topic\r', '\n', 'An', 'swer'))(url, init),
    onAnswerDelta: (text) => visible.push(text),
  });
  assert.equal(turn.answer, 'Answer');
  assert.equal(turn.title, 'Topic');
  assert.deepEqual(visible, ['An', 'swer']);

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
  assert.deepEqual(modelDeadlines.map((ms) => Math.ceil(ms / 1_000)), [2700, 2700, 2700, 2700, 420, 2700, 1200]);
  assert.equal(modelDeadlines[0], timeoutMs);
  assert.ok(modelDeadlines[2] <= modelDeadlines[1], 'Bot calls share the server deadline');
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
const botOutline = [
  { key: '0', title: '03장', depth: 0, page: 90 },
  { key: '1', title: '▣ 04장: 컨텍스트 엔진 조립', depth: 0, page: 128 },
  { key: '1.0', title: '4.1 설명', depth: 1, page: null },
  { key: '2', title: '▣ 05장: 컨텍스트 엔진 강화', depth: 0, page: 162 },
];

function readBotRequest(init) {
  const payload = JSON.parse(init.body);
  assert.ok(!Object.hasOwn(payload, 'max_tokens'));
  assert.ok(!Object.hasOwn(payload, 'max_completion_tokens'));
  return payload;
}

function bookBotReference(messages) {
  const { content } = messages[1];
  return JSON.parse(content.startsWith('Book reference data (JSON)\n') ? content.split('\n', 2)[1] : content);
}

test('Bot can answer from the outline with embedding search available and zero lookups', async () => {
  let requests = 0;
  const result = await answerBookQuestion({
    model: { baseUrl: 'http://vector.test/v1', model: 'fixture' },
    book: botBook, source: { title: 'Fixture', outline: botOutline }, question: 'Which page starts chapter four?',
    turns: [], historySummary: null, store: {},
    searchBook: () => assert.fail('a direct answer must not start an embedding search'),
    request: async (_url, init) => {
      requests++;
      const { messages, tools, tool_choice } = JSON.parse(init.body);
      assert.equal(tool_choice, 'auto');
      assert.ok(tools.some(tool => tool.function.name === 'search_current_book'));
      assert.deepEqual(messages.map(message => message.role), ['system', 'user']);
      assert.equal(bookBotReference(messages).evidence, undefined);
      return streamReply('Chapter four starts on page 128.');
    },
  });
  assert.equal(requests, 1);
  assert.deepEqual(result.addedPages, []);
  assert.equal(result.answer, 'Chapter four starts on page 128.');
});

test('Bot vector evidence uses the current book and skips legacy page loading', async () => {
  const phases = [];
  const activities = [];
  const calls = [];
  const visible = [];
  const turns = [{ id: 'old', question: 'Summarize chapter four', answer: 'Earlier answer',
    outlineKeys: ['1'], addedPages: [{ page: 128, tokens: 145_000 }] }];
  const result = await answerBookQuestion({
    model: { baseUrl: 'http://vector.test/v1', model: 'fixture', contextTokens: 150_000 },
    book: botBook, source: { title: 'Fixture', outline: botOutline }, question: 'Why did it work that way?',
    store: { pages: () => assert.fail('legacy page loading'), clips: () => assert.fail('legacy clip loading') },
    turns, historySummary: null,
    searchBook: async (book, query, progress) => {
      assert.equal(calls.length, 1, 'search starts only after the model requests it');
      assert.deepEqual(book, botBook);
      assert.equal(query, 'section design and dependencies');
      progress('queued');
      progress('running');
      return { status: 'unavailable', hits: [
        { ...book, id: 'match', scope: 'page-ocr', page: 169, snippet: 'Current match' },
        { ...book, folder: 'Foreign', id: 'wrong', scope: 'page-ocr', page: 169, snippet: 'Foreign match' },
      ] };
    },
    onProgress: ({ phase }) => phases.push(phase),
    onToolActivity: (activity) => activities.push(activity),
    onToolFailure: () => assert.fail('matches are available even though the index has failed work'),
    onAnswerDelta: (text) => visible.push(text),
    request: async (_url, init) => {
      const { messages, tools, tool_choice } = readBotRequest(init);
      const context = bookBotReference(messages);
      calls.push(context);
      assert.deepEqual(context.book.outline, botOutline);
      assert.deepEqual(context.history.turns[0].addedPages, [128]);
      assert.deepEqual(tools.map(({ function: fn }) => fn.name), ['search_current_book', 'list_related_books', 'search_library_book']);
      assert.equal(tool_choice, 'auto');
      if (calls.length === 1) {
        assert.deepEqual(messages.map(message => message.role), ['system', 'user']);
        assert.equal(context.evidence, undefined);
        return toolReply('search_current_book', { query: 'section design and dependencies' });
      }
      assert.deepEqual(JSON.parse(messages.at(-1).content), { retrievalStatus: 'unavailable', omittedMatches: 0,
        matches: [{ scope: 'page-ocr', page: 169, text: 'Current match' }] });
      assert.equal(messages[2].tool_calls[0].function.arguments, '{"query":"section design and dependencies"}');
      assert.equal(messages.at(-1).tool_call_id, 'call_1');
      assert.ok(messages[1].content.endsWith('\n\nLatest reader question\nWhy did it work that way?'));
      return streamReply('The evidence explains it.');
    },
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(phases, ['generating', 'queued', 'loadingPages', 'generating']);
  assert.deepEqual(activities, [
    { name: 'search_current_book', step: 1, status: 'running' },
    { name: 'search_current_book', step: 1, status: 'done', resultCount: 1 },
  ]);
  assert.deepEqual(visible, ['The evidence explains it.']);
  assert.deepEqual(result.outlineKeys, []);
  assert.deepEqual(result.addedPages.map(({ page }) => page), [169]);
});

test('the Korean Bot language applies Qwen4 Han and Kana bias to each model round', async () => {
  for (const [language, model, biased] of [['ko', 'qwen4-35b', true], ['en', 'qwen4-35b', false], ['ko', 'another-model', false]]) {
    let calls = 0;
    const result = await answerBookQuestion({
      model: { baseUrl: 'http://bias.test/v1', model },
      language, book: botBook, source: { title: 'Fixture', outline: botOutline }, question: 'Find a passage',
      store: {}, turns: [], historySummary: null,
      searchLibraryOcr: async () => ({ status: 'ready', hits: [] }),
      request: async (_url, init) => {
        const { logit_bias: bias } = readBotRequest(init);
        if (biased) {
          assert.equal(Object.keys(bias).length, 58_913);
          assert.ok(Object.values(bias).every(value => value === -80));
        } else assert.equal(bias, undefined);
        return ++calls === 1 ? toolReply('search_library_ocr', { query: 'Find a passage' }) : streamReply('TITLE: Fixture\nDone.');
      },
    });
    assert.equal(result.answer, 'Done.');
    assert.equal(calls, 2);
  }
});

test('an unavailable or empty vector index does not trigger an outline lookup', async () => {
  for (const status of ['unconfigured', 'indexing', 'unavailable', 'ready']) {
    let calls = 0;
    const failures = [];
    await answerBookQuestion({
      model: { baseUrl: 'http://vector.test/v1', model: 'fixture' },
      book: botBook, source: { title: 'Fixture', outline: botOutline }, question: 'Explain chapter four',
      store: {}, turns: [], historySummary: null, searchBook: async () => ({ status, hits: [] }),
      onToolFailure: (...failure) => failures.push(failure),
      request: async (_url, init) => {
        const { messages } = JSON.parse(init.body);
        if (++calls === 1) return toolReply('search_current_book', { query: 'chapter four design' });
        const evidence = JSON.parse(messages.at(-1).content);
        assert.deepEqual(evidence, { retrievalStatus: status, omittedMatches: 0, matches: [] });
        return streamReply('The lookup returned no passage evidence.');
      },
    });
    assert.equal(calls, 2);
    assert.deepEqual(failures, status === 'unconfigured' || status === 'unavailable' ? [[1, 'search_current_book', status]] : []);
  }
});

test('an interrupted model stream after a tool call ends the turn without another request', async () => {
  let modelCalls = 0;
  let toolCalls = 0;
  const visible = [];
  await assert.rejects(answerBookQuestion({
    model: { baseUrl: 'http://interrupted-bot.test/v1', model: 'fixture' },
    book: botBook, source: { title: 'Fixture', outline: botOutline }, question: 'Explain chapter four',
    store: {}, turns: [], historySummary: null,
    searchBook: async () => { toolCalls += 1; return { status: 'ready', hits: [] }; },
    request: async () => {
      if (++modelCalls === 1) return toolReply('search_current_book', { query: 'chapter four' });
      assert.equal(modelCalls, 2);
      return new Response(delta('Interrupted partial reply'), { headers: { 'content-type': 'text/event-stream' } });
    },
    onAnswerDelta: (text) => visible.push(text),
  }), { code: 'STREAM_INTERRUPTED' });
  assert.equal(modelCalls, 2);
  assert.equal(toolCalls, 1);
  assert.deepEqual(visible, []);
});

test('Bot preserves wire order for tool sections and returns results in request index order', async () => {
  const frame = (delta) => `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\r\n\r\n`;
  const call = (index, id, args) => frame({ tool_calls: [{ index, id, function: { name: 'search_current_book', arguments: args } }] });
  const events = [];
  const searches = [];
  let rounds = 0;
  const result = await answerBookQuestion({
    model: { baseUrl: 'http://ordered-bot.test/v1', model: 'fixture' },
    book: botBook, source: { title: 'Fixture', outline: botOutline }, question: 'Explain chapter four',
    store: {}, turns: [], historySummary: null, onPart: (part) => events.push(part),
    searchBook: async (_book, query) => { searches.push(query); return { status: 'ready', hits: [] }; },
    request: async (_url, init) => {
      if (++rounds === 1) return new Response(
        call(1, 'later-index', '{"query":') + frame({ content: 'Between calls.' }) + call(0, 'earlier-index', '{"query":"first"}') +
        frame({ tool_calls: [{ index: 1, function: { arguments: '"second"}' } }] }) +
        'data: {"choices":[{"index":0,"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
      const { messages } = JSON.parse(init.body);
      assert.deepEqual(messages.slice(-2).map(({ tool_call_id }) => tool_call_id), ['earlier-index', 'later-index']);
      return Response.json({ choices: [{ message: { reasoning_content: 'Inspect the results.', content: 'TITLE: Fixture\nFinal.' } }] });
    },
  });
  assert.deepEqual(searches, ['first', 'second']);
  assert.deepEqual(result.parts.map(({ kind, text, arguments: args }) => [kind, text ?? args]), [
    ['tool', '{"query":"second"}'], ['text', 'Between calls.'], ['tool', '{"query":"first"}'], ['thinking', 'Inspect the results.'], ['text', 'Final.'],
  ]);
  assert.deepEqual(events.filter(({ kind, status }) => kind === 'tool' && status === undefined).map(({ index, arguments: args }) => [index, args]),
    [[0, undefined], [2, undefined]]);
});

test('Bot replays a transcript larger than one SSE frame via its saved session', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const question = 'What happened?';
  const answer = 'A saved reply.';
  const parts = Array.from({ length: 5 }, (_, index) => ({ index, kind: 'thinking', text: '\n'.repeat(256 * 1024) }));
  parts.push({ index: parts.length, kind: 'text', text: answer });
  const turn = { id, question, answer, parts };
  const session = { id, title: null, createdAt: new Date().toISOString(), turns: [turn] };
  const app = express();
  app.use(express.json(), createBookBotRouter({ store: { get: async () => session, source: async () => null },
    resolveModel: () => assert.fail('replayed turns do not invoke the model') }));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const root = `http://127.0.0.1:${server.address().port}`;
    const query = new URLSearchParams(botBook);
    const response = await fetch(`${root}/turns?${query}`, { method: 'POST', body: JSON.stringify({ sessionId: null, turnId: id, revision: 0, question }),
      headers: { Accept: 'text/event-stream', 'Content-Type': 'application/json', 'X-PDFit-Bot-Progress': '5' } });
    const events = [];
    for await (const frame of readServerSentData(response.body)) events.push(parseBookBotStreamEvent(JSON.parse(frame)));
    assert.equal(events.length, 1);
    assert.equal(events[0].partsDeferred, true);
    assert.equal(events[0].turn.parts, undefined);
    const saved = await (await fetch(`${root}/sessions?${query}&id=${id}`)).json();
    assert.deepEqual(saved.session.turns[0].parts, parts);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('replaying an interrupted automatic edit completes the saved turn once', async () => {
  const id = '00000000-0000-4000-8000-000000000002';
  const question = 'Update this outline';
  const turn = { id, question, answer: 'Updated.', autoApply: true, preparedEdit: {
    fileRevision: 'r1', change: { kind: 'outline', entries: [] },
  } };
  const session = { id, title: null, createdAt: new Date().toISOString(), turns: [turn] };
  let applications = 0;
  const app = express();
  app.use(express.json(), createBookBotRouter({
    store: { get: async () => structuredClone(session), source: async () => null, markEditApplied: async () => { turn.editApplied = true; } },
    pageEdits: { ready: async () => {}, write: async (_book, _rev, save) => save() },
    library: { edits: { apply: async () => { applications++; return true; } } },
    resolveModel: () => assert.fail('replay must use the saved edit'),
  }));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const query = new URLSearchParams(botBook);
    const pending = (await (await fetch(`${origin}/sessions?${query}&id=${id}`)).json()).session.turns[0];
    assert.equal(pending.answer, '');
    assert.equal(pending.edit.savePending, true);
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await fetch(`${origin}/turns?${query}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: null, turnId: id, revision: 0, question }) });
      assert.equal(response.status, 200);
      const saved = (await response.json()).session.turns[0];
      assert.equal(saved.answer, turn.answer);
      assert.equal(saved.edit.applied, true);
    }
    assert.equal(applications, 1);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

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
  const foreground = client.embed(endpoint, ['Book Bot query'], false, undefined, (phase) => phases.push(phase));
  assert.deepEqual(phases, ['queued']);
  assert.deepEqual(deadlines, [120_000]);
  release.resolve();
  await Promise.all([background, foreground]);
  assert.deepEqual(phases, ['queued', 'running']);
  assert.deepEqual(deadlines, [120_000, 120_000]);
});

test('Bot sends chosen OCR before the original question and streams only the reply', async () => {
  const calls = [];
  const phases = [];
  const visible = [];
  const question = '4장의 내용을 요약해줘';
  const result = await answerBookQuestion({
    model: { baseUrl: 'http://scope.test/v1', model: 'qwen36-35b', contextTokens: 150_000 },
    book: botBook, source: { title: 'Fixture', outline: botOutline }, question,
    turns: [], historySummary: null,
    store: { pages: async (book, ranges) => {
      assert.deepEqual(book, botBook);
      assert.equal(calls.length, 1);
      assert.deepEqual(visible, []);
      assert.deepEqual(ranges, [{ first: 128, last: 161 }]);
      return [{ page: 128, text: 'Saved OCR' }, { page: 161, text: 'Last page OCR' }];
    } },
    request: async (_url, init) => {
      const { messages } = JSON.parse(init.body);
      const reference = bookBotReference(messages);
      calls.push(reference);
      if (calls.length === 1) {
        assert.equal(reference.question, question);
        assert.equal(messages.length, 2);
        return streamReply('{"outlineKeys":["unknown","1.0",', '"1","1"]}');
      }
      assert.equal(reference.question, undefined);
      assert.deepEqual(messages.map(({ role }) => role), ['system', 'user']);
      assert.ok(messages.at(-1).content.endsWith('\n\nLatest reader question\n' + question));
      assert.doesNotMatch(JSON.stringify(messages), /tool_calls|read_book_context/);
      assert.match(messages[0].content, /Put the direct answer in the opening sentence/);
      return streamReply('TITLE: Chapter four\n', 'First line.', ' Second line.');
    },
    onProgress: ({ phase }) => phases.push(phase), onAnswerDelta: (text) => visible.push(text),
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(phases, ['analyzing', 'loadingPages', 'generating']);
  assert.deepEqual(visible, ['First line.', ' Second line.']);
  assert.equal(result.answer, 'First line. Second line.');
  assert.deepEqual(result.outlineKeys, ['1']);
  assert.deepEqual(result.addedPages.map(({ page }) => page), [128, 161]);
  assert.equal(calls[0].evidence, undefined);
  assert.deepEqual(calls[0].book, calls[1].book);
  assert.deepEqual(calls[1].book.outline, botOutline);
  assert.deepEqual(calls[1].evidence.pages.map(({ page }) => page), [128, 161]);
});

test('Bot rejects raw tool markup even if it spans deltas, including for a non-streaming caller', async () => {
  const raw = '<tool_call>\n<function=read_book_context>\n</function>\n</tool_call>';
  for (const [withDeltas, reply] of [
    [true, () => streamReply('TITLE: Fixture\n', '<to', 'ol_', 'call>', '\n<function=read_book_context>')],
    [true, () => completion(raw)],
    [false, () => streamReply(raw)],
  ]) {
    let calls = 0;
    const visible = [];
    await assert.rejects(answerBookQuestion({
      model: { baseUrl: 'http://tool-markup.test/v1', model: 'fixture' },
      book: botBook, source: { title: 'Fixture', outline: botOutline }, question: 'Explain chapter four',
      store: {}, turns: [], historySummary: null, searchBook: async () => ({ status: 'ready', hits: [] }),
      request: async () => { calls += 1; return reply(); },
      onAnswerDelta: withDeltas ? (text) => visible.push(text) : undefined,
    }), { code: 'unexpected_tool_markup' });
    assert.equal(calls, 1);
    assert.deepEqual(visible, []);
  }
});

test('Bot bounds tool calls and recovers a final reply containing raw tool markup', async () => {
  let calls = 0;
  let searches = 0;
  const parts = [];
  const visible = [];
  const result = await answerBookQuestion({
    model: { baseUrl: 'http://tool-limit.test/v1', model: 'fixture' },
    book: botBook, source: { title: 'Fixture', outline: botOutline }, question: 'Find all sections',
    store: {}, turns: [], historySummary: null,
    onPart: (part) => parts.push(part),
    onAnswerDelta: (text) => visible.push(text),
    searchBook: async () => { searches += 1; return { status: 'ready', hits: [] }; },
    request: async (_url, init) => {
      const { messages, tool_choice } = JSON.parse(init.body);
      if (++calls === 2) {
        assert.equal(tool_choice, undefined);
        assert.equal(JSON.parse(init.body).tools, undefined);
        assert.equal(JSON.parse(messages.at(-1).content).error, 'tool_limit');
        return streamReply('TITLE: Fixture\nI will call ', '<tool_', 'call><function=search_current_book>');
      }
      if (calls === 3) {
        assert.equal(tool_choice, undefined);
        assert.equal(JSON.parse(init.body).tools, undefined);
        assert.deepEqual(messages.map(({ role }) => role), ['system', 'user']);
        assert.match(messages[1].content, /"name":"search_current_book"/);
        assert.match(messages[1].content, /"error":"tool_limit"/);
        assert.match(messages[1].content, /Latest reader question\nFind all sections$/);
        return completion('TITLE: Fixture\nHere is what I found.');
      }
      return Response.json({ choices: [{ finish_reason: 'tool_calls', message: { content: null,
        tool_calls: Array.from({ length: 7 }, (_, index) => ({
          id: 'call_' + index, type: 'function', function: { name: 'search_current_book', arguments: '{"query":"Test"}' },
        })) } }] });
    },
  });
  assert.equal(result.answer, 'Here is what I found.');
  assert.equal(calls, 3);
  assert.equal(searches, 6);
  assert.deepEqual(visible, ['Here is what I found.']);
  assert.deepEqual(parts.filter(({ kind }) => kind === 'text').map(({ text }) => text), ['Here is what I found.']);
});

test('the current-book tool cannot accept an alternate book argument', async () => {
  let calls = 0;
  const result = await answerBookQuestion({
    model: { baseUrl: 'http://tool-arguments.test/v1', model: 'fixture' },
    book: botBook, source: { title: 'Fixture', outline: botOutline }, question: 'Explain this book',
    store: {}, turns: [], historySummary: null,
    searchBook: async () => assert.fail('invalid current-book arguments must not reach retrieval'),
    request: async (_url, init) => {
      if (++calls === 1) return toolReply('search_current_book', { query: 'Test', folder: 'Foreign' });
      const { messages } = JSON.parse(init.body);
      assert.deepEqual(JSON.parse(messages.at(-1).content), { error: 'invalid_arguments' });
      return streamReply('I need passage evidence to answer.');
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.answer, 'I need passage evidence to answer.');
});

test('the agent compacts active history and still sends the full outline', async () => {
  const turns = ['A', 'B'].map((part) => ({ id: part, question: part, answer: part.repeat(14_000) }));
  let calls = 0;
  const result = await answerBookQuestion({
    model: { baseUrl: 'http://agent-history.test/v1', model: 'fixture', contextTokens: 16_384 },
    book: botBook, source: { title: 'Fixture', outline: botOutline }, question: 'What topics did we discuss?',
    store: {}, turns, historySummary: null, searchBook: async () => assert.fail('conversation-only question'),
    request: async (_url, init) => {
      const { messages, tools } = readBotRequest(init);
      if (++calls === 1) {
        assert.equal(tools, undefined);
        assert.match(messages[0].content, /rolling summary/);
        assert.deepEqual(bookBotReference(messages).turns.map(({ question }) => question), ['A']);
        return streamReply('Summary of A');
      }
      assert.equal(tools.length, 3);
      const { book, history } = bookBotReference(messages);
      assert.deepEqual(book.outline, botOutline);
      assert.equal(history.summary, 'Summary of A');
      assert.deepEqual(history.turns.map(({ question }) => question), ['B']);
      return streamReply('We discussed A and B.');
    },
  });
  assert.equal(calls, 2);
  assert.deepEqual(result.historySummary, { through: 1, text: 'Summary of A' });
});

test('an outline-only question skips source reads when there are no retained pages', async () => {
  for (const outline of [botOutline, [], null]) {
    let calls = 0;
    const result = await answerBookQuestion({
      model: { baseUrl: 'http://scope.test/v1', model: 'fixture' },
      book: botBook, source: { title: 'Fixture', outline }, store: {}, turns: [], historySummary: null,
      question: 'What is in the table of contents?',
      request: async (_url, init) => {
        const { messages } = JSON.parse(init.body);
        const { evidence } = bookBotReference(messages);
        if (++calls === 1) return streamReply('{"outlineKeys":[]}');
        assert.deepEqual(evidence.pages, []);
        return streamReply('Overview without a title line');
      },
    });
    assert.equal(calls, 2);
    assert.equal(result.title, 'What is in the table of contents?');
  }
});

test('a follow-up sees previous page references and adds only new page references to the transcript', async () => {
  let calls = 0;
  const question = 'Compare that chapter with the next one.';
  const turns = [{ id: 'saved', question: 'Summarize chapter four', answer: 'Earlier answer', outlineKeys: ['1'],
    addedPages: [{ page: 128, tokens: 20 }, { page: 129, tokens: 20 }] }];
  const result = await answerBookQuestion({
    model: { baseUrl: 'http://scope.test/v1', model: 'fixture' },
    book: botBook, source: { title: 'Fixture', outline: botOutline }, turns, historySummary: null,
    question,
    store: { pages: async (_book, ranges) => {
      assert.equal(calls, 1);
      assert.deepEqual(ranges, [{ first: 162, last: null }, { first: 128, last: 129 }]);
      return [{ page: 128, text: 'Earlier OCR' }, { page: 162, text: 'New OCR' }];
    } },
    request: async (_url, init) => {
      const { messages } = JSON.parse(init.body);
      const prompt = bookBotReference(messages);
      assert.deepEqual(prompt.history.turns[0].addedPages, [128, 129]);
      assert.equal(prompt.history.turns[0].answer, 'Earlier answer');
      if (++calls === 1) {
        assert.equal(prompt.evidence, undefined);
        return streamReply('{"outlineKeys":["2"]}');
      }
      assert.deepEqual(prompt.evidence.pages.map(({ page }) => page), [162, 128]);
      assert.ok(messages.at(-1).content.endsWith('\n\nLatest reader question\n' + question));
      return streamReply('Compared');
    },
  });
  assert.equal(calls, 2);
  assert.deepEqual(result.addedPages.map(({ page }) => page), [162]);
});

test('repeated rollover summarizes the previous summary and tail while keeping the full outline in both stages', async () => {
  const model = { baseUrl: 'http://scope.test/v1', model: 'qwen36-35b', contextTokens: 16_384 };
  const turns = [];
  let historySummary = null;
  for (let index = 0; index < 3; index += 1) {
    turns.push({ id: 'saved-' + index, question: 'Past question ' + index, answer: 'Past answer ' + index,
      addedPages: [{ page: 128 + index, tokens: 13_108 }] });
    let calls = 0;
    const result = await answerBookQuestion({
      model, book: botBook, source: { title: 'Fixture', outline: botOutline }, store: {}, turns, historySummary,
      question: 'What have we discussed?',
      request: async (_url, init) => {
        const { messages } = JSON.parse(init.body);
        const { book, history, evidence } = bookBotReference(messages);
        assert.deepEqual(book.outline, botOutline);
        if (++calls === 1) {
          assert.match(messages[0].content, /rolling summary/);
          assert.equal(history.summary, historySummary?.text ?? null);
          assert.deepEqual(history.turns.map(({ answer }) => answer), ['Past answer ' + index]);
          assert.equal(evidence, undefined);
          return streamReply(JSON.stringify({ outlineKeys: [], historySummary: 'Summary ' + index }));
        }
        assert.deepEqual(history, { summary: 'Summary ' + index, turns: [] });
        return streamReply('Answer using the summary');
      },
    });
    assert.equal(calls, 2);
    assert.deepEqual(result.historySummary, { through: index + 1, text: 'Summary ' + index });
    historySummary = result.historySummary;
  }
});

test('oversized selected OCR fits the Qwen answer window without extra model calls', async () => {
  const pages = Array.from({ length: 20 }, (_, index) => ({ page: index + 90, text: '문서 내용을 읽고 정리합니다. '.repeat(100) }));
  const model = { baseUrl: 'http://scope.test/v1', model: 'toolspace-35b-a3b', contextTokens: 16_384 };
  const calls = [];
  await answerBookQuestion({
    model, book: botBook, source: { title: 'Fixture', outline: botOutline },
    store: { pages: async () => pages }, turns: [], historySummary: null, question: '책 전체를 요약해줘',
    request: async (_url, init) => {
      calls.push(readBotRequest(init));
      return streamReply(calls.length === 1 ? '{"outlineKeys":["0","1","2"]}' : 'TITLE: Summary\nAnswer');
    },
  });
  assert.equal(calls.length, 2);
  const count = await bookBotPromptTokenCounter(model.model);
  assert.ok(count(calls[0].messages) + 2048 <= model.contextTokens);
  assert.ok(count(calls[1].messages) + 4096 <= model.contextTokens);
  const { evidence } = bookBotReference(calls[1].messages);
  assert.ok(evidence.omittedOcrPages > 0);
  assert.ok(evidence.pages.length > 0);
  assert.equal(evidence.pages.length + evidence.omittedOcrPages, pages.length);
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
  const answerQueued = Promise.withResolvers();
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
  const chat = answerBookQuestion({
    model: { ...upstream, model: 'chat' }, book: botBook, source: { title: 'Fixture', outline: null },
    store: {}, question: 'Question', turns: [], historySummary: null,
    request: (url, init) => !JSON.parse(init.body).messages[1].content.startsWith('Book reference data (JSON)')
      ? request('chat plan', '{"outlineKeys":[]}')(url, init)
      : request('chat answer', 'TITLE: Topic\nAnswer')(url, init),
    onProgress: ({ phase }) => {
      phases.chat.push(phase);
      if (phase === 'queued') {
        if (phases.chat.includes('analyzing')) answerQueued.resolve();
        else chatQueued.resolve();
      }
    },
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
    await answerQueued.promise;
    tagResponse.resolve('["프로그래밍"]');
    assert.equal((await chat).answer, 'Answer');
    assert.deepEqual(await tags, ['프로그래밍']);
    assert.equal(await next, 'text');
    assert.deepEqual(order, ['scan A', 'scan B', 'chat plan', 'tags', 'chat answer', 'next scan']);
    assert.deepEqual(phases, { chat: ['queued', 'analyzing', 'queued', 'generating'], tags: ['queued', 'running'] });
    assert.deepEqual(deadlines.slice(0, 4), [1_200_000, 1_200_000, 1_200_000, 15]);
    assert.ok(deadlines[4] > 1_199_000 && deadlines[4] <= 1_200_000);
    assert.equal(deadlines[5], 1_200_000);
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
