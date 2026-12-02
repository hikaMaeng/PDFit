import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { setTimeout as delay } from 'node:timers/promises';

const { PDFIT_TEST_ORIGIN: origin, PDFIT_TEST_CONTAINER: container, PDFIT_TEST_PROJECT: project } = process.env;
assert.ok(origin && new URL(origin).hostname === '127.0.0.1' && new URL(origin).port !== '15203');
assert.ok(project?.startsWith('pdfit-bot-pages-') && container === project + '-pdfit-1');
const identity = spawnSync('docker', ['inspect', container, '--format', '{{index .Config.Labels "com.docker.compose.project"}}'], { encoding: 'utf8' });
assert.equal(identity.stdout.trim(), project);

function sql(statement) {
  const result = spawnSync('docker', ['exec', '-i', container, 'psql', '-XAt', '-U', 'books', '-d', 'books', '-v', 'ON_ERROR_STOP=1'], {
    input: statement, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

const bookQuery = new URLSearchParams({ folder: 'Scan', filename: 'Parallel.pdf' });
const outline = [
  { key: '0', title: 'Chapter 1', depth: 0, page: 1 },
  { key: '1', title: 'Chapter 4', depth: 0, page: 8 },
  { key: '1.0', title: 'Details', depth: 1, page: 12 },
  { key: '2', title: 'Chapter 5', depth: 0, page: 22 },
];

async function send(path, method = 'GET', body, expected = 200, headers = {}) {
  const response = await fetch(origin + path, {
    method, signal: AbortSignal.timeout(25_000), body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers },
  });
  const data = await response.text();
  assert.equal(response.status, expected, data);
  return data;
}

assert.deepEqual(JSON.parse(await send('/api/settings/ai-servers')), []);
await send('/api/outlines/Scan/Parallel.pdf', 'PUT', { entries: outline });
assert.match(sql(`INSERT INTO book_page_ocr_search (folder,filename,page_index,source_size,source_modified_at,body)
SELECT folder, filename, i, size, CASE WHEN i = 11 THEN 'stale-version' ELSE modified_at END,
'Synthetic OCR marker ' || (i+1) FROM books CROSS JOIN generate_series(0,39) AS i
WHERE folder='Scan' AND filename='Parallel.pdf'
ON CONFLICT (folder,filename,page_index) DO UPDATE SET source_modified_at=EXCLUDED.source_modified_at, body=EXCLUDED.body;`), /INSERT 0 40/);

sql(`
  INSERT INTO books (folder, filename, size, modified_at)
    SELECT 'Foreign', filename, size, modified_at FROM books WHERE (folder, filename) = ('Scan', 'Parallel.pdf')
    ON CONFLICT DO NOTHING;
  INSERT INTO book_page_ocr_search (folder, filename, page_index, source_size, source_modified_at, body)
    SELECT folder, filename, 0, size, modified_at, 'FOREIGN stronger vector'
    FROM books WHERE (folder, filename) IN (('Foreign', 'Parallel.pdf'), ('Scan', 'Other.pdf'))
    ON CONFLICT (folder, filename, page_index) DO UPDATE SET body = EXCLUDED.body;
  INSERT INTO book_comments (id, folder, filename, body, reference_pages)
    VALUES ('${randomUUID()}', 'Scan', 'Parallel.pdf', 'Reader vector note', ARRAY[30]);
  INSERT INTO tags (name) VALUES ('AI'), ('agents');
  INSERT INTO book_tags (folder, filename, tag_id)
    SELECT b.folder, b.filename, t.id FROM books b CROSS JOIN tags t
    WHERE (b.folder, b.filename) IN (('Scan','Parallel.pdf'), ('Scan','Other.pdf'))
      OR ((b.folder, b.filename) = ('Foreign','Parallel.pdf') AND t.name = 'AI');
`);

const calls = [];
const queryInputs = [];
const otherViewerUrl = '/viewer/Scan/Other.pdf?page=1';
const otherCitation = `[Other.pdf p. 1](${otherViewerUrl})`;
let holdBrowserStages = false;
let browserUsesBareCitation = false;
const browserPlan = Promise.withResolvers();
const browserCloseToolBatch = Promise.withResolvers();
const browserToolFinish = Promise.withResolvers();
const browserFirstDelta = Promise.withResolvers();
const browserFinalDelta = Promise.withResolvers();
const upstream = createServer(async (req, res) => {
  const data = [];
  for await (const chunk of req) data.push(chunk);
  const { messages, input, tools, tool_choice } = JSON.parse(Buffer.concat(data));
  if (req.url === '/v1/embeddings') {
    if (holdBrowserStages && input.some((text) => text.startsWith('query: '))) await browserToolFinish.promise;
    const vectors = input.map((text, index) => {
      if (text.startsWith('query: ')) queryInputs.push(text);
      const embedding = text.includes('FOREIGN') || text.startsWith('query: ') ? [0, 1, 0, 0]
        : text.includes('marker 30') ? [0.1, 1, 0, 0]
        : text.includes('Reader vector note') ? [0.2, 1, 0, 0] : [1, 0, 0, 0];
      return { index, embedding };
    });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: vectors }));
    return;
  }
  const content = messages[1].content;
  const context = JSON.parse(content.startsWith('Book reference data (JSON)\n') ? content.split('\n', 2)[1] : content);
  const frame = (delta) => 'data: ' + JSON.stringify({ choices: [{ delta, index: 0 }] }) + '\n\n';
  const emit = (content) => frame({ content });
  const done = 'data: {"choices":[{"index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  const toolsDone = 'data: {"choices":[{"index":0,"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n';
  res.setHeader('Content-Type', 'text/event-stream');
  if (messages[0].content.startsWith('Translate each JSON array item')) {
    res.end(emit(JSON.stringify(context)) + done);
    return;
  }
  calls.push({ context, messages, tools, tool_choice });
  const question = content.split('\nLatest reader question\n').at(-1);
  const last = messages.at(-1);
  const call = (name, args, id) => {
    const parts = JSON.stringify(args);
    res.end(emit('Looking up sources.') +
      frame({ tool_calls: [{ id, type: 'function', index: 0, function: { name, arguments: parts.slice(0, 10) } }] }) +
      frame({ tool_calls: [{ index: 0, function: { arguments: parts.slice(10) } }] }) + toolsDone);
  };
  if (question === 'Summarize chapter four' && last.role === 'user') {
    if (holdBrowserStages) {
      await browserPlan.promise;
      res.write(frame({ reasoning_content: 'Inspect the open book.' }));
      res.write(emit('Looking up sources.'));
      res.write(frame({ tool_calls: [{ id: 'current-search', type: 'function', index: 0,
        function: { name: 'search_current_book', arguments: '{"query":' } }] }));
      res.write(emit('I will also check related books.'));
      res.write(frame({ tool_calls: [{ id: 'parallel-related', type: 'function', index: 1,
        function: { name: 'list_related_books', arguments: '{}' } },
      { index: 0, function: { arguments: '"Relevant semantic marker"}' } }] }));
      await browserCloseToolBatch.promise;
      return res.end(toolsDone);
    }
    return call('search_current_book', { query: 'Relevant semantic marker' }, 'current-search');
  }
  if (question === 'Continue explaining the design.') {
    if (last.role === 'user') return call('list_related_books', {}, 'related');
    if (last.tool_call_id === 'related') return call('search_library_book', { book: 'Parallel', query: 'Relevant semantic marker' }, 'ambiguous');
    if (last.tool_call_id === 'ambiguous') return call('search_library_book', { book: 'Other', folder: 'Scan', query: 'Relevant semantic marker' }, 'other');
    const answer = browserUsesBareCitation ? [
      'SYNTHETIC OCR MARKER & OTHER.PDF PAGE 1',
      '',
      '- Parallel appears at [PDF p. 1].',
      `- Other.pdf (Scan). Its text at [PDF p. 1] is listed at ${otherViewerUrl}.`,
      `- Keep [the existing citation](${otherViewerUrl}) and \`${otherViewerUrl}\`.`,
      '- Unretrieved path stays plain /viewer/Foreign/Parallel.pdf?page=1.',
      `- Compare Parallel [PDF p. 1] against Other.pdf using ${otherViewerUrl}.`,
    ].join('\n') : `Compare with [Other, page 1](${otherViewerUrl}).`;
    const title = messages[0].content.includes('Start with exactly one line') ? 'TITLE: Other.pdf page 1\n' : '';
    res.end(emit(title + answer) + done);
    return;
  }
  if (question === 'Simulate tool markup') {
    for (const fragment of ['<tool_', 'call>', '\n<function=read_book_context>', '\n</function>\n</tool_call>']) {
      res.write(emit(fragment));
    }
  } else {
    if (holdBrowserStages) res.write(frame({ reasoning: 'Compare the returned results.' }));
    res.write(emit(messages[0].content.includes('Start with exactly one line')
      ? 'TITLE: Fixture\nFirst fragment. ' : 'First fragment. '));
    if (holdBrowserStages) {
      browserFirstDelta.resolve();
      await browserFinalDelta.promise;
    }
    res.write(emit('Second fragment.'));
  }
  res.end(done);
});
upstream.listen(0, '0.0.0.0');
await once(upstream, 'listening');
let serverId;
try {
  const { id } = JSON.parse(await send('/api/settings/ai-servers', 'POST', {
    name: 'Book Bot test', url: 'http://host.docker.internal:' + upstream.address().port + '/v1',
    models: { llm: 'qwen36-35b' }, ocrConcurrency: 2, botContextTokens: 150_000,
    embeddingCandidates: [{ name: 'fixture/book-vectors', dimensions: 4, indexDimensions: 2,
      embeddingConcurrency: 12, maxInputTokens: 512, matryoshka: true, revision: '',
      queryPrefix: 'query: ', documentPrefix: 'doc: ' }],
  }, 201));
  serverId = id;
  const servers = JSON.parse(await send('/api/settings/ai-servers'));
  const server = servers.find((candidate) => candidate.id === serverId);
  await send('/api/settings/ai-models/defaults', 'PATCH', {
    role: 'embedding', choice: { serverId, modelId: server.embeddingCandidates[0].id },
  });
  const deadline = Date.now() + 50_000;
  let indexed = 0;
  while (Date.now() < deadline) {
    indexed = Number(sql('SELECT count(DISTINCT source) FROM embedding_chunks'));
    if (indexed >= 42) break;
    await delay(400);
  }
  assert.ok(indexed >= 42, `Expected the 39 current book pages, a note and two foreign pages, indexed ${indexed}`);
  const sessionId = randomUUID();
  const sessions = '/api/book-bot/sessions?' + bookQuery + '&id=' + sessionId;
  const opened = JSON.parse(await send(sessions, 'POST', undefined, 201));
  assert.deepEqual(opened.context, { title: 'Parallel', outline });
  assert.deepEqual(opened.session.turns, []);
  assert.equal(calls.length, 0);

  const postTurn = (data, version = '4') => send('/api/book-bot/turns?' + bookQuery, 'POST', { ...data, sessionId }, 200,
    { Accept: 'text/event-stream', 'X-PDFit-Bot-Progress': version }).then((stream) =>
    stream.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6))));

  const first = { turnId: randomUUID(), revision: 0, question: 'Summarize chapter four' };
  const events = await postTurn(first);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].context, { book: opened.context, history: { summary: null, turns: [] } });
  assert.equal(calls[0].messages.length, 2);
  assert.deepEqual(calls[0].tools.map(({ function: fn }) => fn.name), [
    'search_current_book', 'list_related_books', 'search_library_book', 'get_page_ocr', 'list_book_clips', 'get_book_clip',
    'get_pdf_info', 'lookup_yes24_book', 'get_book_index', 'add_page_comment', 'edit_book_outline', 'edit_book_index', 'edit_page_ocr', 'align_outline_pages_from_ocr',
    'number_outline_titles_from_ocr', 'delete_book_outline', 'regenerate_book_outline', 'build_book_outline_from_text',
    'scan_page_ocr', 'read_pdf_page_image', 'import_book_index_from_ocr', 'set_book_index_first_page',
  ]);
  assert.equal(calls[0].tool_choice, 'auto');
  assert.deepEqual(calls[1].context.book, opened.context);
  assert.deepEqual(calls[1].messages.map(({ role }) => role), ['system', 'user', 'assistant', 'tool']);
  assert.ok(calls[1].messages[1].content.endsWith('\n\nLatest reader question\n' + first.question));
  assert.deepEqual(calls[1].messages[2].tool_calls, [{ id: 'current-search', type: 'function',
    function: { name: 'search_current_book', arguments: '{"query":"Relevant semantic marker"}' } }]);
  assert.equal(calls[1].messages[3].tool_call_id, 'current-search');
  const { matches } = JSON.parse(calls[1].messages[3].content);
  assert.equal(matches.length, 12);
  assert.deepEqual(matches[0], { scope: 'page-ocr', page: 30, text: 'Synthetic OCR marker 30' });
  assert.deepEqual(matches[1], { scope: 'book-comment', page: 30, text: 'Reader vector note' });
  assert.ok(matches.every(({ page, text }) => page !== 12 && !text.includes('FOREIGN')));
  assert.deepEqual(queryInputs, ['query: Relevant semantic marker']);
  assert.deepEqual(events.filter(({ type }) => type === 'progress').map(({ phase }) => phase),
    ['preparing', 'generating', 'loadingPages', 'generating', 'saving']);
  assert.deepEqual(events.filter(({ type }) => type === 'delta').map(({ text }) => text), ['First fragment. ', 'Second fragment.']);
  assert.equal(events.at(-1).revision, 1);
  assert.deepEqual(events.filter(({ type }) => type === 'tool'), [
    { type: 'tool', step: 1, name: 'search_current_book', status: 'running' },
    { type: 'tool', step: 1, name: 'search_current_book', status: 'done', resultCount: 12 },
  ]);
  assert.deepEqual(Object.keys(events.at(-1).turn), ['id', 'question', 'answer', 'tools']);
  assert.deepEqual(events.at(-1).turn.tools, [{ step: 1, name: 'search_current_book', status: 'done', resultCount: 12 }]);
  assert.equal((await postTurn(first)).at(-1).revision, 1);
  assert.equal(calls.length, 2);
  const firstSaved = JSON.parse(sql(`SELECT turns->0 FROM book_bot_sessions WHERE id='${sessionId}';`));
  const wantedPages = matches.filter(({ scope }) => scope === 'page-ocr').map(({ page }) => page);
  assert.deepEqual(firstSaved.addedPages.map(({ page }) => page), wantedPages);
  assert.deepEqual(firstSaved.outlineKeys, []);

  // Resume an existing session whose earlier turn has already been compacted.
  sql(`UPDATE book_bot_sessions SET history_summary =
    '{"through":1,"text":"FIRST INTERNAL SUMMARY"}'::jsonb WHERE id='${sessionId}';`);
  assert.equal((await postTurn({ turnId: randomUUID(), revision: 1, question: 'What have we discussed?' })).at(-1).revision, 2);
  assert.deepEqual(calls[2].context.history, { summary: 'FIRST INTERNAL SUMMARY', turns: [] });
  assert.equal(calls.length, 3);
  assert.equal(calls[2].messages.length, 2);
  assert.equal(queryInputs.length, 1);

  const legacyEvents = await postTurn({ turnId: randomUUID(), revision: 2, question: 'Continue explaining the design.' }, '3');
  assert.ok(legacyEvents.some(({ phase }) => phase === 'loadingPages'));
  assert.ok(legacyEvents.every(({ type }) => type !== 'tool'));
  const otherSaved = legacyEvents.at(-1);
  assert.equal(otherSaved.revision, 3);
  assert.equal(otherSaved.turn.answer, `Compare with [Other, page 1](${otherViewerUrl}).`);
  assert.deepEqual(calls[3].context.history.turns.map(({ question }) => question), ['What have we discussed?']);
  const related = JSON.parse(calls[4].messages.at(-1).content);
  assert.deepEqual(related.books.map(({ folder, filename, sharedTags }) => ({ folder, filename, sharedTags })), [
    { folder: 'Scan', filename: 'Other.pdf', sharedTags: ['AI', 'agents'] },
    { folder: 'Foreign', filename: 'Parallel.pdf', sharedTags: ['AI'] },
  ]);
  const ambiguous = JSON.parse(calls[5].messages.at(-1).content);
  assert.equal(ambiguous.error, 'ambiguous_book');
  assert.deepEqual(ambiguous.books.map(({ folder }) => folder), ['Foreign', 'Scan']);
  const other = JSON.parse(calls[6].messages.at(-1).content);
  assert.deepEqual(other.book, { folder: 'Scan', filename: 'Other.pdf', title: 'Other' });
  assert.deepEqual(other.matches, [{ scope: 'page-ocr', page: 1, text: 'FOREIGN stronger vector',
    viewerUrl: otherViewerUrl, citation: otherCitation }]);
  assert.deepEqual(JSON.parse(sql(`SELECT turns->2->'addedPages' FROM book_bot_sessions WHERE id='${sessionId}';`)), []);
  assert.equal(queryInputs.length, 2);
  assert.equal(calls.length, 7);
  assert.ok(calls.every(({ context }) => JSON.stringify(context.book) === JSON.stringify(opened.context)));
  const restored = JSON.parse(await send(sessions));
  assert.deepEqual(restored.session.turns.map(({ question }) => question),
    [first.question, 'What have we discussed?', 'Continue explaining the design.']);
  assert.doesNotMatch(JSON.stringify(restored), /INTERNAL SUMMARY|addedPages|outlineKeys/);

  const legacySessionId = randomUUID();
  const legacySession = '/api/book-bot/sessions?' + bookQuery + '&id=' + legacySessionId;
  const legacyTurn = { id: randomUUID(), question: 'Earlier unanswered question',
    answer: '<tool_call>\n<function=read_book_context>\n</function>\n</tool_call>' };
  await send(legacySession, 'POST', undefined, 201);
  sql(`UPDATE book_bot_sessions SET turns = '${JSON.stringify([legacyTurn])}'::jsonb WHERE id='${legacySessionId}';`);
  assert.deepEqual(JSON.parse(await send(legacySession)).session.turns, [{ ...legacyTurn, answer: '' }]);
  await send('/api/book-bot/turns?' + bookQuery, 'POST', { sessionId: legacySessionId,
    revision: 0, turnId: legacyTurn.id, question: legacyTurn.question }, 502);
  assert.deepEqual(JSON.parse(sql(`SELECT turns->0 FROM book_bot_sessions WHERE id='${legacySessionId}';`)), legacyTurn);

  const output = process.env.PDFIT_TEST_OUTPUT;
  assert.ok(output);
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome', headless: true });
  try {
    holdBrowserStages = true;
    const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1280, height: 900 } });
    await page.addInitScript(() => localStorage.setItem('pdfit.language', 'ko'));
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(origin + '/viewer/Scan/Parallel.pdf?engine=legacy&page=1');
    await page.getByRole('button', { name: '스캔 상태', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Bot', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Bot' });
    await dialog.getByRole('log').getByText(legacyTurn.question, { exact: true }).waitFor();
    await dialog.getByRole('log').getByRole('alert').getByText('답변을 받지 못했습니다. 질문을 다시 보내 재시도하세요.').waitFor();
    assert.doesNotMatch(await dialog.getByRole('log').innerText(), /tool_call|read_book_context/);
    await page.screenshot({ path: path.join(output, 'invalid-saved-reply.png') });
    await dialog.getByRole('button', { name: '새 채팅' }).click();
    await dialog.getByRole('textbox', { name: '질문' }).fill('Summarize chapter four');
    await dialog.getByRole('button', { name: '질문 보내기' }).click();
    await dialog.getByRole('status').getByText('답변을 생성하는 중…').waitFor();
    await page.screenshot({ path: path.join(output, 'deciding.png') });
    browserPlan.resolve();
    const log = dialog.getByRole('log');
    const dialogs = (name) => log.locator('details').filter({ has: page.getByLabel(name, { exact: true }) });
    const tool = dialogs('search_current_book');
    const toolHeader = tool.getByLabel('search_current_book', { exact: true });
    const relatedTool = dialogs('list_related_books');
    const think = log.getByLabel('Think', { exact: true }).first();
    const isOpen = (locator) => locator.evaluate((element) => element.open);
    await log.getByText('I will also check related books.', { exact: true }).waitFor();
    await toolHeader.waitFor();
    await relatedTool.getByLabel('list_related_books', { exact: true }).waitFor();
    assert.equal(await isOpen(tool), false);
    assert.equal(await isOpen(relatedTool), false);
    await think.waitFor();
    assert.equal(await log.getByText('Inspect the open book.', { exact: true }).isVisible(), false);
    await think.click();
    await log.getByText('Inspect the open book.', { exact: true }).waitFor();
    await think.click();
    await page.screenshot({ path: path.join(output, 'intermediate-message.png') });
    browserCloseToolBatch.resolve();
    await toolHeader.getByText('실행 중', { exact: true }).waitFor();
    assert.equal(await isOpen(tool), false);
    assert.equal(await isOpen(relatedTool), false);
    await toolHeader.click();
    await tool.getByRole('heading', { name: '인자' }).waitFor();
    await tool.getByText('{"query":"Relevant semantic marker"}', { exact: true }).waitFor();
    await tool.getByRole('heading', { name: '응답' }).waitFor();
    await page.screenshot({ path: path.join(output, 'tool-running.png') });
    browserToolFinish.resolve();
    await browserFirstDelta.promise;
    await tool.getByText('결과 12건', { exact: true }).waitFor();
    await tool.getByText(/Synthetic OCR marker 30/).waitFor();
    await relatedTool.getByText('완료', { exact: true }).waitFor();
    await log.getByText('First fragment.', { exact: true }).waitFor();
    assert.equal(await log.getByText('Compare the returned results.', { exact: true }).isVisible(), false);
    const transcript = await log.innerText();
    const anchors = ['Looking up sources.', 'search_current_book', 'I will also check related books.', 'list_related_books', 'First fragment.'];
    assert.ok(anchors.every((item, at) => transcript.includes(item) && (!at || transcript.indexOf(item) > transcript.indexOf(anchors[at - 1]))));
    assert.equal(await log.getByRole('button', { name: /도구 호출/ }).count(), 0);
    await page.screenshot({ path: path.join(output, 'tool-result-and-stream.png') });
    browserFinalDelta.resolve();
    await dialog.getByRole('log').getByText('First fragment. Second fragment.', { exact: true }).waitFor();
    assert.equal(await isOpen(tool), true);
    assert.doesNotMatch(await log.innerText(), /tool_calls|TITLE: Fixture/);
    await page.screenshot({ path: path.join(output, 'final-answer.png') });
    await dialog.getByRole('textbox', { name: '질문' }).fill('');
    await page.reload();
    await page.getByRole('button', { name: 'Bot', exact: true }).click();
    await dialog.getByRole('log').getByText('First fragment. Second fragment.', { exact: true }).waitFor();
    assert.equal(await isOpen(tool), false);
    assert.equal(await isOpen(relatedTool), false);
    await toolHeader.click();
    await tool.getByText(/Synthetic OCR marker 30/).waitFor();
    const trace = JSON.parse(await send('/api/book-bot/sessions?' + bookQuery + '&id=latest')).session.turns[0].parts;
    assert.deepEqual(trace.map(({ kind }) => kind), ['thinking', 'text', 'tool', 'text', 'tool', 'thinking', 'text']);
    assert.deepEqual(calls[8].messages.slice(-2).map(({ tool_call_id }) => tool_call_id), ['current-search', 'parallel-related']);
    assert.equal(trace[2].arguments, '{"query":"Relevant semantic marker"}');
    assert.equal(trace[2].result, calls[8].messages.at(-2).content);
    assert.equal(trace[4].result, calls[8].messages.at(-1).content);
    assert.equal(calls.length, 9);
    assert.equal(queryInputs.length, 3);
    holdBrowserStages = false;
    browserUsesBareCitation = true;
    await dialog.getByRole('textbox', { name: '질문' }).fill('Continue explaining the design.');
    await dialog.getByRole('button', { name: '질문 보내기' }).click();
    const chatLog = dialog.getByRole('log');
    const relatedLink = chatLog.getByRole('link', { name: 'Other.pdf p. 1', exact: true }).first();
    const namedLink = chatLog.getByRole('link', { name: 'OTHER.PDF PAGE 1', exact: true });
    await relatedLink.waitFor();
    assert.equal(await relatedLink.getAttribute('href'), otherViewerUrl);
    assert.equal(await namedLink.getAttribute('href'), otherViewerUrl);
    assert.equal(await chatLog.getByRole('link', { name: 'PDF PAGE 1', exact: true }).count(), 0);
    assert.equal(await chatLog.getByRole('link', { name: 'Other.pdf p. 1', exact: true }).count(), 3);
    assert.equal(await chatLog.getByRole('link', { name: '[PDF p. 1]', exact: true }).count(), 2);
    assert.equal(await chatLog.getByRole('link', { name: 'the existing citation', exact: true }).getAttribute('href'), otherViewerUrl);
    await chatLog.getByText(otherViewerUrl, { exact: true }).waitFor();
    assert.equal(await chatLog.getByRole('link', { name: /Foreign\/Parallel\.pdf/ }).count(), 0);
    await chatLog.getByRole('status').waitFor({ state: 'hidden' });
    const saved = JSON.parse(await send('/api/book-bot/sessions?' + bookQuery + '&id=latest')).session.turns.at(-1).answer;
    assert.ok(saved.startsWith(`SYNTHETIC OCR MARKER & [OTHER.PDF PAGE 1](${otherViewerUrl})`));
    assert.ok(saved.includes(`Its text at ${otherCitation} is listed at ${otherCitation}.`));
    assert.ok(saved.includes(`Compare Parallel [PDF p. 1] against Other.pdf using ${otherCitation}.`));
    await page.reload();
    await page.getByRole('button', { name: 'Bot', exact: true }).click();
    await namedLink.waitFor();
    assert.equal(await relatedLink.getAttribute('href'), otherViewerUrl);
    assert.equal(await namedLink.getAttribute('href'), otherViewerUrl);
    await page.screenshot({ path: path.join(output, 'other-book-citation.png') });
    await Promise.all([page.waitForURL(origin + otherViewerUrl), namedLink.click()]);
    assert.deepEqual(pageErrors, []);
  } finally {
    browserPlan.resolve();
    browserCloseToolBatch.resolve();
    browserToolFinish.resolve();
    browserFinalDelta.resolve();
    await browser.close();
  }
  const badEvents = await postTurn({ turnId: randomUUID(), revision: 3, question: 'Simulate tool markup' }, '5');
  assert.deepEqual(badEvents.filter(({ type }) => type !== 'progress'), [{ type: 'error', status: 502 }]);
  assert.equal(JSON.parse(await send(sessions)).session.turns.length, 3);
  assert.equal(calls.length, 14);
  const { session: titled } = JSON.parse(await send('/api/book-bot/turns?' + bookQuery, 'POST', {
    sessionId: null, turnId: randomUUID(), revision: 0, question: 'Continue explaining the design.',
  }));
  assert.equal(titled.title, 'Other.pdf page 1');
  assert.ok(titled.turns[0].answer.startsWith(`SYNTHETIC OCR MARKER & [OTHER.PDF PAGE 1](${otherViewerUrl})`));
  assert.equal(calls.length, 18);
  console.log(JSON.stringify({ apiCalls: 12, browserCalls: 6, wantedPages, firstMatch: matches[0].page, foreignHits: 0, stalePageExcluded: 12,
    related: related.books.map(({ title, sharedTags }) => ({ title, sharedTags })), resolvedOther: other.book.title,
    vectorQueries: queryInputs.length, restoredTurns: 3,
    phases: events.filter(({ type }) => type === 'progress').map(({ phase }) => phase), browserErrors: 0,
    invalidReply: { leakedDeltas: 0, status: 502, saved: false, historicMarkupHidden: true }, relatedTitlePreserved: true }, null, 2));
} finally {
  try {
    if (serverId) {
      await send('/api/settings/ai-models/defaults', 'PATCH', { role: 'embedding', choice: null });
      await send('/api/settings/ai-servers/' + serverId, 'DELETE');
    }
  } finally {
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  }
}
