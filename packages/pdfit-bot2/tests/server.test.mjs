import { corrected, priorChange, rejected, requiresNewDecision, verifiedAnswer, webSettled, reconcileOutline } from '../dist/server/execution.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { bot2Tools, invokeBot2Tool, sanitizeData } from '../dist/server/tools.js';
import { trackPendingJob, reconcileJob, recordAttempt, reconcileRetry, unfinished } from '../dist/server/reconcile.js';
import { directOperation, directOperationAnswer } from '../dist/server/directOperations.js';
import { citationMarkdown, pageFromHref, internalHref } from '../dist/front/links.js';
import { savedOcrRead } from '../dist/server/savedOcr.js';
import { modelFailure, modelFailureAnswer } from '../dist/server/failure.js';

const context = { tabId: 'tab', surface: 'viewer', book: { folder: 'folder', filename: 'book.pdf' }, revision: 'one' };
test('saved OCR is revision-bound, cancellable and never takes over writes or a different book', async () => {
  const local = { ...context, viewer: { access: 'local' }, page: 16, pageCount: 19 };
  const command = { kind: 'read', action: 'ocr.read_pages', args: { from: 9, to: 13 } };
  const controller = new AbortController();
  const calls = [];
  const read = async (book, revision, indices, source) => {
    calls.push({ book, revision, indices, source });
    return { pages: indices.map(i => i === 9 ? null : { text: String(i + 1) }), sourceRevision: 'snapshot' };
  };
  const get = (cmd = command, ctx = local, reader = read) => savedOcrRead(cmd, ctx, reader, controller.signal);
  for (const changed of [{ revision: undefined }, { viewer: { access: 'sample' } }, { viewer: { access: 'free-drive' } },
    { book: { ...local.book, driveFileId: 'remote' } }]) assert.equal(get(command, { ...local, ...changed }), undefined);
  for (const changed of [{ kind: 'change' }, { action: 'viewer.outline_import' }, { action: 'ocr.scan_page' },
    { args: { ...command.args, folder: 'folder', filename: 'other.pdf' } }]) assert.equal(get({ ...command, ...changed }), undefined);
  assert.equal(savedOcrRead(command, local, undefined, controller.signal), undefined);
  const result = await get()();
  assert.deepEqual(result.missing, [10]);
  assert.deepEqual(result.pages.map(p => p.page), [9, 11, 12, 13]);
  assert.deepEqual(calls, [
    { book: local.book, revision: 'one', indices: [8, 9, 10, 11], source: undefined },
    { book: local.book, revision: 'one', indices: [12], source: 'snapshot' },
  ]);
  assert.equal((await get({ ...command, action: 'ocr.read', args: {} })()).text, '16');
  await assert.rejects(get(command, local, async () => { throw new Error('stale revision'); }), /stale revision/);
  controller.abort();
  await assert.rejects(get(), { name: 'AbortError' });
  assert.equal(calls.length, 3);
});

const options = { pool: undefined, complete: async () => ({ content: '', toolCalls: [] }) };
const signal = new AbortController().signal;
const invoke = (name, args, extra = {}, target = context) => invokeBot2Tool(name, args, target, { ...options, ...extra }, signal);

test('a failed model call tells the reader why, and other errors stay private', () => {
  const failed = fields => modelFailure(Object.assign(new Error('AI model request failed.'), { name: 'AiModelRequestError', ...fields }));
  const limited = modelFailureAnswer(failed({ httpStatus: 429, providerDetail: 'Rate limit exceeded: `free-models-per-day`.' }));
  assert.match(limited, /요청 한도.*HTTP 429/);
  assert.ok(limited.endsWith('공급자 메시지: `Rate limit exceeded: free-models-per-day .`'), limited);
  assert.match(modelFailureAnswer(failed({ httpStatus: 401 })), /API 키/);
  assert.match(modelFailureAnswer(failed({ httpStatus: 402 })), /크레딧/);
  assert.match(modelFailureAnswer(failed({ failureKind: 'transient-transport', httpStatus: 503 })), /끊겼습니다\(HTTP 503\)/);
  assert.match(modelFailureAnswer(failed({ failureKind: 'upstream-error', httpStatus: 200 })), /처리하지 못했습니다\. \(/);
  assert.match(modelFailureAnswer(modelFailure(new DOMException('late', 'TimeoutError'))), /제한 시간/);
  assert.equal(modelFailure(new Error('database password rejected')), undefined);
});

test('browser commands require a real action, allowed surface, and valid argument schema', async () => {
  assert.equal((await invoke('execute_action', { action: 'made.up', args: {} })).status, 'failed');
  assert.equal((await invoke('execute_action', { action: 'viewer.navigate', args: { page: 0 } })).status, 'failed');
  assert.equal((await invoke('execute_action', { action: 'outline.align', args: {} }, {}, { ...context, surface: 'library' })).status, 'failed');
  const result = await invoke('execute_action', { action: 'outline.align', args: {} });
  assert.equal(result.command.action, 'outline.align');
  assert.equal(result.command.kind, 'change');
  const discovered = await invoke('discover_actions', { action: 'outline.align' });
  assert.equal(discovered.result.action.id, 'outline.align');
  assert.ok(discovered.result.action.parameters);
});

test('viewer offers the study calendar directly and reserves plan defaults for creation', async () => {
  const names = bot2Tools(options, context).map(t => t.function.name);
  for (const action of ['month', 'books', 'count', 'plan', 'delete_plan']) {
    assert.ok(names.includes('pdfit_calendar__' + action));
  }
  assert.equal((await invoke('pdfit_calendar__plan', {})).command.action, 'calendar.plan');
  assert.equal((await invoke('pdfit_calendar__plan', {}, {}, { ...context, book: undefined })).status, 'failed');
  const id = '11111111-1111-4111-8111-111111111111';
  for (const args of [{ id }, { filename: 'Other.pdf' }, { weekdays: [] }, { weekdays: [1, 1] }, { daily: 0 }]) {
    assert.equal((await invoke('pdfit_calendar__plan', args)).status, 'failed');
  }
  assert.equal((await invoke('pdfit_calendar__plan', { id, start: '2026-12-28', weekdays: [1, 3], daily: 7 })).command.kind, 'change');
  assert.equal(directOperation('전체 쪽수를 확인하고 이 책을 학습계획으로 등록해 줘', context), undefined);
});

test('stable surface tools execute outline and state directly and discovery supplies schemas in one result', async () => {
  const first = bot2Tools(options, context);
  const next = bot2Tools(options, { ...context, page: 42, outline: { entries: [{ title: 'changed' }] } });
  assert.deepEqual(first, next);
  assert.ok(first.some(tool => tool.function.name === 'pdfit_viewer__outline'));
  assert.ok(first.some(tool => tool.function.name === 'pdfit_outline__align'));
  const command = (await invoke('pdfit_viewer__outline', { offset: 213, limit: 10 })).command;
  assert.deepEqual(command.args, { offset: 213, limit: 10 });
  assert.equal((await invoke('pdfit_viewer__outline', { limit: 101 })).status, 'failed');
  assert.equal((await invoke('pdfit_viewer__outline', {}, {}, { ...context, surface: 'library' })).status, 'failed');
  const found = await invoke('discover_actions', { query: '목차 연결' });
  assert.ok(found.result.actions.some(action => action.id === 'outline.align' && action.parameters));
  assert.equal((await invoke('discover_actions', { query: 'nonexistent-unique-query' })).status, 'done');
});

test('explicit structured viewer queries and whole-outline linking use deterministic operations, ambiguous edits stay with the model', () => {
  const read = directOperation('목차 인수 시험입니다. 현재 뷰어의 실제 목차를 도구로 읽고 첫 5개 제목, 각 제목의 PDF 페이지 연결 여부, 전체 목차 항목 수를 알려 주세요. 현재 뷰어 상태도 조회하여 현재 PDF 페이지 및 전체 페이지 수를 알려 주세요. 조회만 수행하고 목차나 책을 변경하지 마세요.', context);
  assert.deepEqual(read.actions, [{ action: 'viewer.outline', args: { offset: 0, limit: 5 } }, { action: 'viewer.state', args: {} }]);
  assert.equal(directOperation('목차에서 실제 페이지가 연결되지 않았다. 목차의 각 아이템 명을 검색하고 실제 페이지에 연결하라', context).kind, 'outline-align');
  assert.equal(directOperation('목차 첫 5개만 페이지 연결해줘', context), undefined);
  assert.equal(directOperation('목차의 2번 항목을 페이지에 연결해줘', context), undefined);
  assert.equal(directOperation('목차 내용을 요약하고 분석해 줘', context), undefined);
  assert.equal(directOperation('목차 연결하지 말고 현재 연결 여부를 조회해 줘', context).kind, 'outline-read');
  assert.deepEqual(directOperation('목차 6~10번째 제목을 알려 줘', context).actions[0].args, { offset: 5, limit: 5 });
  read.results = [{ action: 'viewer.outline', status: 'done', data: { status: 'ok', total: 213, linked: 0, unlinked: 213, entries: [{ title: '첫 제목', page: null }] } },
    { action: 'viewer.state', status: 'done', data: { page: 74, pageCount: 290 } }];
  assert.match(directOperationAnswer(read), /213개/);
  assert.match(directOperationAnswer(read), /74 \/ 290쪽/);
});

test('quiz and diagram are structured artifacts with validated references and correct choices', async () => {
  const questions = [{ question: '2+2?', choices: ['3', '4'], correctIndex: 1, explanation: 'Two and two make four.' }];
  const quiz = await invoke('create_quiz', { title: 'Arithmetic', questions });
  assert.equal(quiz.artifact.kind, 'quiz');
  assert.deepEqual(quiz.artifact.data.questions, questions);
  assert.equal((await invoke('create_quiz', { title: 'Invalid', questions: [{ ...questions[0], correctIndex: 9 }] })).status, 'failed');
  const nodes = [{ id: 'a', label: 'Start' }, { id: 'b', label: 'End' }];
  const diagram = await invoke('create_diagram', { title: 'Flow', nodes, edges: [{ from: 'a', to: 'b' }] });
  assert.equal(diagram.artifact.kind, 'diagram');
  assert.equal((await invoke('create_diagram', { title: 'Invalid', nodes, edges: [{ from: 'a', to: 'unknown' }] })).status, 'failed');
});

test('media output is attached through the account-scoped asset route, not model data', async () => {
  const png = Buffer.from([137, 80, 78, 71]);
  const image = await invoke('generate_image', { title: 'Illustration', prompt: 'A leaf' }, { generateImage: async () => ({ bytes: png, mimeType: 'image/png' }) });
  assert.equal(image.artifact.kind, 'image');
  assert.match(image.artifact.data.url, /^\/api\/bot2\/assets\//);
  assert.deepEqual(image.media.bytes, png);
  assert.equal((await invoke('generate_image', { title: 'Unsupported', prompt: 'SVG' }, { generateImage: async () => ({ bytes: Buffer.from('x'), mimeType: 'image/svg+xml' }) })).status, 'failed');
});

test('credentials and opaque image bytes are removed before tool results reach model messages', () => {
  assert.deepEqual(sanitizeData({ title: 'model', headers: { Authorization: 'hidden' }, token: 'hidden', clientSecret: 'hidden', imageBase64: 'hidden', nested: { visible: 'yes' } }),
    { title: 'model', nested: { visible: 'yes' } });
  assert.equal(sanitizeData('https://user:pass@host/a?token=secret'), 'https://[redacted]@host/a?token=[redacted]');
});

const state = () => ({ context, turn: { steps: [] }, pendingJobs: [], attemptKeys: {}, recoveredSteps: [] });
const command = (id, action, args = {}) => ({ id, action, args, kind: 'read', label: action });

test('only a matching job ID and book can resolve the pending OCR step', () => {
  const run = state();
  run.turn.steps.push({ id: 'step', status: 'pending' });
  trackPendingJob(run, command('step', 'ocr.scan_document'), { job: { id: 'job-a' } }, Date.now());
  assert.equal(unfinished(run), true);
  reconcileJob(run, command('read', 'ocr.status'), { job: { id: 'job-b', status: 'completed' } });
  assert.equal(run.turn.steps[0].status, 'pending');
  reconcileJob(run, command('read', 'ocr.status', { folder: 'different', filename: 'other.pdf' }), { job: { id: 'job-a', status: 'completed' } });
  assert.equal(run.turn.steps[0].status, 'pending');
  reconcileJob(run, command('read', 'ocr.status'), { job: { id: 'job-a', status: 'completed' } });
  assert.equal(run.turn.steps[0].status, 'done');
  assert.equal(unfinished(run), false);
});

test('a successful verified retry may resolve a failed attempt, but uncertainty is retained', () => {
  const run = state();
  run.turn.steps.push({ id: 'failed', status: 'failed' }, { id: 'unknown', status: 'unknown' }, { id: 'success', status: 'done' });
  for (const id of ['failed', 'unknown', 'success']) recordAttempt(run, id, 'outline.align', {});
  reconcileRetry(run, 'success');
  assert.deepEqual(run.recoveredSteps, ['failed']);
  assert.equal(unfinished(run), true);
  assert.equal(run.turn.steps[1].status, 'unknown');
});

test('education and batch jobs complete only when their registered IDs are confirmed', () => {
  const run = state();
  run.turn.steps.push({ id: 'education', status: 'pending' }, { id: 'batch', status: 'pending' });
  trackPendingJob(run, command('education', 'study.education_generate', { id: 'set' }), { id: 'job' }, Date.now());
  trackPendingJob(run, command('batch', 'study.batch_start'), { batch: { id: 'batch-id' } }, Date.now());
  reconcileJob(run, command('read', 'study.education_generation', { id: 'wrong-set' }), { id: 'job', status: 'succeeded' });
  assert.equal(run.turn.steps[0].status, 'pending');
  reconcileJob(run, command('read', 'study.education_generation', { id: 'set' }), { id: 'job', status: 'succeeded' });
  reconcileJob(run, command('read', 'study.batch_status'), { batch: { id: 'batch-id', status: 'done' } });
  assert.equal(unfinished(run), false);
});

test('page citations become in-viewer links, including ranges and lists, without touching code or links', () => {
  assert.equal(citationMarkdown('근거 [PDF p. 12] 입니다'), '근거 [PDF p. 12](#pdfit-page-12) 입니다');
  assert.equal(citationMarkdown('[PDF p. 3-5]'), '[PDF p. 3](#pdfit-page-3)-[5](#pdfit-page-5)');
  assert.equal(citationMarkdown('[PDF pp. 3, 7]'), '[PDF p. 3](#pdfit-page-3), [7](#pdfit-page-7)');
  assert.equal(citationMarkdown('`[PDF p. 2]` [PDF p. 2](#x)'), '`[PDF p. 2]` [PDF p. 2](#x)');
  assert.equal(pageFromHref('#pdfit-page-12'), 12);
  assert.equal(pageFromHref('#pdfit-page-0'), null);
  assert.equal(internalHref('/viewer/folder/book.pdf?page=3'), true);
  assert.equal(internalHref('//evil.example/viewer/a/b'), false);
});

test('a quiz can be saved into a book comment, and malformed quizzes never reach the browser', async () => {
  assert.ok(bot2Tools(options, context).some(tool => tool.function.name === 'pdfit_comments__create' && tool.function.parameters.properties.quiz));
  assert.ok(bot2Tools(options, context).some(tool => tool.function.name === 'pdfit_viewer__robo'), 'the robot is always on the viewer, so its tool is not left to discovery');
  const quiz = { choices: ['A', 'B', 'C'], correct: 1, explanation: 'B is stated on the page.' };
  const saved = await invoke('pdfit_comments__create', { body: 'Which is it?', referencePages: [3], quiz });
  assert.deepEqual(saved.command.args.quiz, quiz);
  assert.equal((await invoke('pdfit_comments__create', { body: 'Q', quiz: { choices: ['only'], correct: 0 } })).status, 'failed');
  assert.equal((await invoke('pdfit_comments__create', { body: 'Q', quiz: { choices: ['A', 'B'] } })).status, 'failed');
});

test('reader-only controls are offered in the local reader and refused elsewhere', async () => {
  const { actionFor, isActionAvailable } = await import('../dist/common/actions.js');
  const spec = actionFor;
  const local = { surface: 'viewer', viewer: { access: 'local' } };
  const drive = { surface: 'viewer', viewer: { access: 'free-drive' } };
  assert.ok(bot2Tools({}, drive).some(tool => tool.function.name === 'pdfit_drive__comment_create'));
  for (const id of ['viewer.robo', 'viewer.comments_control', 'viewer.comic_open', 'viewer.outline_stop']) {
    assert.ok(isActionAvailable(spec(id), local), id);
    assert.equal(isActionAvailable(spec(id), drive), false, id);
  }
  for (const id of ['viewer.back', 'viewer.scroll']) assert.ok(isActionAvailable(spec(id), drive), id);
});

test('content search pages keep citations, distinguish the server limit and leave other tools intact', async () => {
  const { pageSearchHits } = await import('../dist/server/tools.js');
  const data = { hits: Array.from({ length: 100 }, (_, i) => ({ page: i + 1, link: '/viewer/' + i, snippet: 'text'.repeat(80) })), hasMore: true };
  for (const action of ['library.find_content', 'library.book_content']) {
    const first = pageSearchHits({ action, args: {} }, data);
    assert.equal(first.nextOffset, 10);
    assert.ok(JSON.stringify(first).length < JSON.stringify(data).length / 8);
    const all = [];
    for (let offset = 0; offset !== undefined;) {
      const page = pageSearchHits({ action, args: { offset, limit: 9 } }, data);
      all.push(...page.hits);
      offset = page.nextOffset;
      if (offset === undefined) assert.match(page.guidance, /Narrow/);
    }
    assert.deepEqual(all, data.hits);
    const last = pageSearchHits({ action, args: { offset: 90 } }, { ...data, hasMore: false });
    assert.equal(last.hasMore, false);
    assert.equal(last.nextOffset, undefined);
  }
  assert.equal(pageSearchHits({ action: 'other', args: {} }, data), data);
});

test('only a successful matching correction clears a rejected input', () => {
  const run = state();
  Object.assign(run.turn, { question: '플로매칭 웹 검색', artifacts: [] });
  const step = { id: 'a', action: 'search_web', status: 'failed', message: '검색어 불일치' };
  run.turn.steps.push(step);
  rejected(run, step, { query: 'flow matching' });
  corrected(run, 'search_book', { query: '플로매칭' });
  assert.equal(verifiedAnswer(run, '책에서만 확인했습니다.').status, 'incomplete');
  corrected(run, 'search_web', { query: '플로매칭' });
  assert.equal(verifiedAnswer(run, '결과').status, 'complete');
  run.turn.question = '플로매칭을 설명해 줘. 필요하다면 책 본문 외에도 웹검색등으로 추가 자료를 모아';
  run.turn.steps.push({ ...step, id: 'b', recovered: false });
  const answer = verifiedAnswer(run, '설명');
  assert.equal(answer.status, 'complete');
  assert.match(answer.answer, /보조 웹 검색/);
  assert.equal(webSettled(run), true);
  run.turn.steps = [{ action: 'search_web', status: 'done' }];
  assert.equal(webSettled(run), true);
  run.turn.question = '웹 검색을 두 번 해 줘';
  assert.equal(webSettled(run), false);
});

test('a failed prerequisite and an existing write receipt both prevent a second dispatch', () => {
  const run = { ...state(), batchStart: 0, attemptKeys: {} };
  const change = { id: 'one', action: 'comments.create', kind: 'change', args: { body: 'text' } };
  run.turn.steps.push({ action: 'ocr.read', status: 'failed' });
  assert.equal(requiresNewDecision(run, change), true);
  run.turn.steps.push({ ...change, status: 'unknown' });
  recordAttempt(run, change.id, change.action, change.args);
  assert.equal(priorChange(run, { ...change, id: 'two' }).status, 'unknown');
  run.turn.steps[1].status = 'done';
  assert.equal(priorChange(run, { ...change, id: 'three' }).status, 'done');
  assert.equal(priorChange(run, { ...change, args: { body: 'other' } }), undefined);
});

test('empty answers and unverified comment saves are incomplete', () => {
  const run = state();
  Object.assign(run.turn, { question: '코멘트로 저장해 줘', artifacts: [] });
  assert.equal(verifiedAnswer(run, '  ').status, 'incomplete');
  assert.equal(verifiedAnswer(run, '저장했습니다.').status, 'incomplete');
  run.turn.steps.push({ action: 'comments.create', status: 'done' });
  assert.equal(verifiedAnswer(run, '저장했습니다.').status, 'complete');
});

test('a bookstore poll and a cancellation can only settle the matching book and job', () => {
  const run = { ...state(), pendingJobs: [], attemptKeys: {} };
  const target = { folder: 'A', filename: 'a.pdf' };
  run.turn.steps.push({ id: 'lookup', status: 'pending' }, { id: 'cancel', status: 'pending' });
  trackPendingJob(run, { id: 'lookup', action: 'bookstore.find', args: target }, {}, 0);
  trackPendingJob(run, { id: 'cancel', action: 'ocr.cancel_scan', args: { ...target, id: 'scan' } }, {}, 0);
  reconcileJob(run, { action: 'bookstore.read', args: { ...target, folder: 'B' } }, { polling: false });
  reconcileJob(run, { action: 'ocr.status', args: target }, { job: { id: 'other', status: 'cancelled' } });
  assert.equal(run.pendingJobs.length, 2);
  reconcileJob(run, { action: 'bookstore.read', args: target }, { polling: false });
  reconcileJob(run, { action: 'ocr.status', args: target }, { job: { id: 'scan', status: 'cancelled' } });
  assert.equal(unfinished(run), false);
});

test('direct routing distinguishes consent, interpretation, speech and tail ranges', async () => {
  for (const question of ['목차를 페이지에 연결해도 될지 알려줘', '목차를 페이지에 연결해 달라는 게 아니야', '현재 페이지에서 저자가 한 주장을 알려줘']) {
    assert.equal(directOperation(question, context), undefined);
    const result = await invokeBot2Tool('pdfit_outline__align', {}, context, {}, new AbortController().signal, question);
    assert.equal(result.status, 'failed');
  }
  assert.deepEqual(directOperation('현재 페이지를 읽어줘', context).actions, [{ action: 'viewer.speech_control', args: { operation: 'play' } }]);
  assert.equal(directOperation('목차에서 마지막 3개 항목을 보여줘', context).lastCount, 3);
  for (const access of ['sample', 'free-drive']) {
    const names = bot2Tools({}, { ...context, viewer: { access } }).map(tool => tool.function.name);
    for (const name of ['pdfit_outline__align', 'pdfit_viewer__speech_control', 'pdfit_viewer__robo']) assert.ok(!names.includes(name));
  }
});

test('incomplete alignment requires every unresolved key and an actual destination', () => {
  const run = state();
  const first = { id: 'align', action: 'outline.align', status: 'failed' };
  run.turn.steps.push(first);
  reconcileOutline(run, first, 'failed', { unresolved: 2, unresolvedEntries: [{ key: 'a' }, { key: 'b' }] });
  const set = (key, page) => reconcileOutline(run, { action: 'viewer.outline_set_page', args: { key, page } }, 'done');
  set('a', 5); set('b', null); set('c', 7);
  assert.equal(unfinished(run), true);
  set('b', 8);
  assert.equal(unfinished(run), false);
});

test('a web failure never suggests retrying completed book search', async () => {
  const { failureDetails, botText } = await import('../dist/front/messages.js');
  const steps = [{ action: 'search_book', label: 'search_book', status: 'done' }, { action: 'search_web', label: 'DuckDuckGo', status: 'failed', message: '통신 오류' }];
  assert.deepEqual(failureDetails({ steps }, botText('ko')), ['DuckDuckGo · 실패 · 통신 오류']);
});

test('a library still indexing can return partial evidence, never a verified absence', async () => {
  const search = result => invokeBot2Tool('search_book', { query: '플로매칭' }, context,
    { searchBook: async () => result }, new AbortController().signal);
  for (const status of ['unconfigured', 'unavailable', 'indexing']) {
    assert.equal((await search({ status, hits: [] })).status, 'failed');
  }
  const hits = [{ page: 12, text: '플로매칭' }];
  const result = await search({ status: 'indexing', hits });
  assert.equal(result.status, 'done');
  assert.equal(result.result.partial, true);
  assert.deepEqual(result.result.hits, hits);
  assert.equal((await search({ status: 'ready', hits: [] })).status, 'done');
});

test('eight turns append to the exact input across failures, cancellation, images and JSONB reordering', async () => {
  const { newState, modelMessages } = await import('../dist/server/index.js');
  const reorder = value => JSON.parse(JSON.stringify(value, (_, item) =>
    item && !Array.isArray(item) && typeof item === 'object' ? Object.fromEntries(Object.entries(item).reverse()) : item));
  let run = null, sent = [];
  for (let i = 0; i < 8; i++) {
    let current = newState({ turnId: String(i), sessionId: 'one', question: 'Q' + i,
      context: { tabId: 'test', surface: 'viewer' }, ...(i === 1 && { images: [{name:'sample',mimeType:'image/png',base64:'YQ=='}] }) }, null, 'test', run);
    const send = () => {
      current = reorder(current);
      const input = modelMessages(current, [], 100000);
      assert.equal(JSON.stringify(input.slice(0, sent.length)), JSON.stringify(sent));
      sent = input;
    };
    send();
    if (i && i % 2 === 0) assert.equal(sent.at(-2).content, 'raw');
    for (let j = 0; j < 4; j++) {
      const calls = Array.from({ length: j ? 1 : 2 }, (_, k) => ({ id: [i,j,k].join('-'), type: 'function', function:{ name:'read', arguments:'{}' } }));
      current.messages.push({ role: 'assistant', content: 'work', tool_calls: calls },
        ...calls.map(call => ({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ status: j === 2 ? 'unknown' : 'done', data: 'x'.repeat(1200) }) })));
      send();
    }
    if (i % 2) current.messages.push({role:'assistant',content:'raw'});
    else current.messages.push({role:'assistant',content:null,tool_calls:['one','two'].map(id => ({id,type:'function',function:{name:'act',arguments:'{}'}}))},
      { role:'tool',tool_call_id:'one',content:'ok' });
    current.turn.status = i % 2 ? 'incomplete' : 'cancelled';
    current.turn.answer = 'display only';
    run = { state: current };
  }
  assert.ok(sent.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url')));
  assert.equal(sent.filter(m => m.tool_call_id === 'two' && JSON.parse(m.content).status === 'unknown').length, 4);
  const corrupt = structuredClone(run.state);
  corrupt.messages.splice(3,1);
  assert.throws(() => modelMessages(corrupt,[],100000), /prefix mismatch/);
  assert.throws(() => modelMessages(run.state,[],6000), /exceed/);
});

test('diagram edit requires the matching saved image, accepts correction and never repeats a create', async () => {
  const { newState, acceptReceipt } = await import('../dist/server/index.js');
  const { bindComment, commentKey } = await import('../dist/server/commentDiagram.js');
  const first = newState({ turnId: 'one', context, question: '다이어그램을 코멘트로 만들어줘' }, null, 'owner', null);
  const command = { kind: 'change', action: 'comments.create', args: { body: 'A', attachments: [1] }, id: 'c' };
  assert.ok(bindComment(first, command));
  first.turn.artifacts.push({ kind: 'diagram', id: 'd' });
  assert.equal(bindComment(first, command), undefined);
  assert.deepEqual(command.args, { body: 'A', diagramId: 'd' });
  first.commentWrites = { [commentKey(first, command)]: 'c' };
  first.turn.steps.push({ id: 'c', action: command.action, status: 'done' });
  assert.equal(priorChange(first, { ...command, args: { body: ' A ', ...context.book } }).previousCommandId, 'c');
  for (const imageId of ['other', 'd']) {
    const state = newState({ turnId: 'two', context, question: '마지막 코멘트에 다이어그램을 추가해' }, null, 'owner', { state: first });
    assert.ok(bindComment(state, command));
    const edit = { kind: 'change', action: 'comments.attach_diagram', args: { id: 'c' }, id: 'e' };
    assert.equal(bindComment(state, edit), undefined);
    assert.equal(edit.diagram.id, 'd');
    state.pending = { command: edit, toolCallId: 't' };
    state.turn.steps.push({ id: 'e', action: edit.action, status: 'running' });
    acceptReceipt({ state }, { context, receipt: { commandId: 'e', status: 'done', data: { id: 'c', images: [{ id: imageId }] } } });
    assert.equal(verifiedAnswer(state, '코멘트에 추가했습니다.').status, imageId === 'd' ? 'complete' : 'incomplete');
  }
});

test('comment edits and deletes are confirmed by their own receipts', () => {
  for (const action of ['comments.edit', 'drive.comment_edit', 'comments.delete', 'drive.comment_delete']) {
    const verb = action.endsWith('edit') ? '수정' : '삭제';
    const turn = { question: '코멘트를 ' + verb + '해', steps: [{ action, status: 'done' }], artifacts: [] };
    assert.equal(verifiedAnswer({ turn, recoveredSteps: [] }, '코멘트를 ' + verb + '했습니다.').status, 'complete');
  }
});

test('a literal diagram does not start an unrelated document search', async () => {
  const { suppliedDiagram } = await import('../dist/server/commentDiagram.js');
  const question = '입력과 출력 이라는 본문에 입력 → 출력 두 노드의 다이어그램을 코멘트로 만들어줘';
  assert.equal(suppliedDiagram(question), true);
  for (const evidence of ['책에서 찾아', '목차를 참고해서', '출처를 인용해서', '설명도 넣어']) {
    assert.equal(suppliedDiagram(evidence + ' ' + question), false);
  }
  assert.equal(suppliedDiagram('다이어그램도 포함해서 코멘트로 만들어줘'), false);
});
