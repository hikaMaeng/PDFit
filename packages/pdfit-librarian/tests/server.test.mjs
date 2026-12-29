import { corrected, priorChange, rejected, requiresNewDecision, verifiedAnswer, webSettled, blockedBook, reconcileBulk } from '../dist/server/execution.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { invokeLibrarianTool, librarianTools, sanitizeData } from '../dist/server/tools.js';
import { trackPendingJob, reconcileJob, recordAttempt, guardChange, attemptKey, searchingInCircles, unfinished } from '../dist/server/reconcile.js';
import { acceptReceipt } from '../dist/server/index.js';

const signal = new AbortController().signal;
const book = { folder: 'AI', filename: 'Attention.pdf' };
const other = { folder: 'AI', filename: 'Other.pdf' };
const complete = async () => ({ content: '', toolCalls: [] });
const invoke = (name, args, extra = {}) => invokeLibrarianTool(name, args, { pool: undefined, complete, ...extra }, signal);

const page = '어텐션은 질의와 키의 유사도로 값을 가중합한다. 트랜스포머는 순환 없이 동작한다.';
const catalog = {
  summary: async () => ({ books: 2, untagged: 1, tags: 1, folders: [{ name: 'AI', books: 2 }], tagFolders: [] }),
  status: async () => ({ books: 2, untagged: 1, tags: 1, folders: [], tagFolders: [], withoutOutline: 1, withoutOcr: 1, duplicateGroups: 0, duplicates: [] }),
  select: async query => ({ total: 120, books: Array.from({ length: query.limit }, (_, index) => ({ ...book, filename: `${query.offset + index}.pdf` })) }),
  card: async target => target.filename === book.filename ? { ...book, outline: [] } : null,
  topicHits: async queries => [
    { ...book, source: 'outline', query: queries[0], page: 3, text: '어텐션' }, { ...book, source: 'page', query: queries[0], page: 5, text: page },
    { ...other, source: 'title', query: queries[0], text: other.filename },
  ],
  pages: async () => [{ page: 5, text: page }],
};

test('the librarian has no viewer tools, offers the bulk change, and needs a catalog for shelf tools', () => {
  const names = librarianTools({ complete, catalog }).map(tool => tool.function.name);
  assert.deepEqual(names, librarianTools({ complete, catalog }).map(tool => tool.function.name));
  for (const name of ['pdfit_library__bulk_change', 'pdfit_tag_folders__move_tag', 'pdfit_tag_folders__order', 'shelf_status', 'select_books', 'book_card', 'research_topic', 'book_evidence']) {
    assert.ok(names.includes(name), name);
  }
  assert.equal(names.filter(name => /viewer|annotations|outline__align|translation|speech/.test(name)).length, 0);
  assert.equal(librarianTools({ complete }).some(tool => tool.function.name === 'shelf_status'), false);
});

test('actions of the viewer are unknown to the librarian', async () => {
  assert.equal((await invoke('execute_action', { action: 'viewer.navigate', args: { page: 1 } })).status, 'failed');
  assert.equal((await invoke('discover_actions', { action: 'annotations.create' })).result.actions.length, 0);
  const command = (await invoke('pdfit_library__bulk_change', { operation: 'add_tag', tag: '_사서', books: [book, other] })).command;
  assert.equal(command.action, 'library.bulk_change');
  assert.equal(command.kind, 'change');
  assert.equal((await invoke('pdfit_library__bulk_change', { operation: 'rename', books: [book] })).status, 'failed');
});

test('selection pages through the shelf and the topic search ranks books and links pages', async () => {
  const selected = await invoke('select_books', { limit: 100, offset: 100 }, { catalog });
  assert.equal(selected.result.total, 120);
  assert.equal(selected.result.nextOffset, null);
  assert.equal((await invoke('select_books', { sql: 'x' }, { catalog })).status, 'failed');
  const found = (await invoke('research_topic', { queries: ['어텐션'] }, { catalog, searchLibrary: async () => ({ status: 'done', hits: [{ ...other, page: 9, snippet: '비슷한 뜻' }] }) })).result;
  assert.equal(found.meaningSearch, 'done');
  assert.equal(found.totalCandidates, 2);
  assert.match(found.books[0].samples[0].link, /^\/viewer\/AI\/[^?]+\?page=\d+$/);
  const offline = (await invoke('research_topic', { queries: ['어텐션'] }, { catalog, searchLibrary: async () => { throw new Error('offline'); } })).result;
  assert.equal(offline.meaningSearch, 'unavailable');
});

test('evidence keeps only quotes that are on the cited page', async () => {
  const answer = { evidence: [
    { page: 5, quote: '어텐션은 질의와 키의  유사도로 값을 가중합한다.', claim: '정의' },
    { page: 5, quote: '어텐션은 1990년에 발명되었다.', claim: '지어낸 인용' },
    { page: 6, quote: '트랜스포머는 순환 없이 동작한다.', claim: '다른 쪽' },
  ] };
  const read = await invoke('book_evidence', { ...book, question: '어텐션이 뭐야?', terms: ['어텐션'] },
    { catalog, complete: async messages => { assert.match(messages[1].content, /\[PDF p\. 5\]/); return { content: '```json\n' + JSON.stringify(answer) + '\n```', toolCalls: [] }; } });
  assert.deepEqual(read.result.evidence.map(item => item.page), [5]);
  assert.equal(read.result.rejectedQuotes, 2);
  assert.match(read.result.evidence[0].link, /\?page=5$/);
  assert.ok(read.completion);
  const empty = await invoke('book_evidence', { ...book, question: 'q' }, { catalog: { ...catalog, pages: async () => [] } });
  assert.equal(empty.result.evidence.length, 0);
  assert.equal(empty.completion, undefined);
});

const state = () => ({ declinedActions: [], unknownWrites: [], changedBooks: [], recoveredSteps: [], turn: { steps: [] } });
const command = (action, args, kind = 'change') => ({ id: '1', action, args, kind, label: action });

test('a second book cannot be changed one at a time, and refused or unknown changes are not repeated', () => {
  const current = state();
  assert.equal(guardChange(current, command('tags.add', { ...book, tag: 'a' })), undefined);
  assert.equal(guardChange(current, command('tags.add', { ...book, tag: 'b' })), undefined);
  assert.match(guardChange(current, command('tags.add', { ...other, tag: 'a' })), /bulk_change/);
  assert.equal(guardChange(current, command('tags.list', {}, 'read')), undefined);
  current.declinedActions.push('library.delete_book');
  assert.match(guardChange(current, command('library.delete_book', other)), /declined/);
  const bulk = command('library.bulk_change', { operation: 'move', books: [book] });
  assert.equal(guardChange(current, bulk), undefined);
  current.unknownWrites.push(attemptKey(bulk.action, bulk.args));
  assert.match(guardChange(current, bulk), /unknown result/);
});

test('a refusal settles the step, so the turn is not left unfinished', () => {
  const tabId = 'tab', id = 'command';
  const run = { phase: 'waiting', state: { ...state(), context: { tabId }, messages: [], pendingJobs: [], attemptKeys: {},
    turn: { steps: [{ id, status: 'running' }] }, pending: { command: command('library.bulk_change', {}), toolCallId: 'call', issuedAt: 0 } } };
  run.state.pending.command.id = id;
  acceptReceipt(run, { context: { tabId, surface: 'library' }, receipt: { commandId: id, status: 'failed', declined: true, message: '거절' } });
  assert.deepEqual(run.state.declinedActions, ['library.bulk_change']);
  assert.equal(unfinished(run.state), false);
});

test('searching for a tool over and over is cut off', () => {
  const search = { action: 'discover_actions' };
  assert.equal(searchingInCircles([search, search, search]), false);
  assert.equal(searchingInCircles([{ action: 'shelf_status' }, search, search, search, search]), true);
  assert.equal(searchingInCircles([search, search, search, { action: 'shelf_status' }]), false);
});

test('credentials never reach the model', () => {
  assert.deepEqual(sanitizeData({ apiKey: 'x', headers: {}, url: 'http://a:b@host/?token=1', name: 'ok' }), { url: 'http://[redacted]@host/?token=[redacted]', name: 'ok' });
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

test('a comment is a direct library tool even without a book', async () => {
  assert.ok(librarianTools({complete}).some(tool => tool.function.name === 'pdfit_comments__create'));
  const { command } = await invoke('pdfit_comments__create', { body: 'summary' });
  assert.equal(command.action, 'comments.create');
  assert.equal(command.kind, 'change');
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

test('a policy block stays open until an approved bulk change covers that operation and book', () => {
  const run = state();
  const change = command('library.favorite_set', { ...book, enabled: true });
  run.turn.steps.push({ ...change, status: 'failed' });
  blockedBook(run, change);
  reconcileBulk(run, command('library.bulk_change', { operation: 'favorite', books: [other] }));
  reconcileBulk(run, command('library.bulk_change', { operation: 'unfavorite', books: [book] }));
  assert.equal(unfinished(run), true);
  reconcileBulk(run, command('library.bulk_change', { operation: 'favorite', books: [book] }));
  assert.equal(unfinished(run), false);
});

test('a library action cannot rely on an implicit current book or page', async () => {
  for (const name of ['pdfit_library__open_book', 'pdfit_ocr__read', 'pdfit_tags__add']) {
    assert.equal((await invoke(name, {})).status, 'failed');
  }
  assert.equal((await invoke('pdfit_ocr__read', book)).status, 'failed');
  assert.equal((await invoke('pdfit_ocr__read', { ...book, page: 1 })).command.action, 'ocr.read');
});

test('malformed evidence is distinguishable from an empty evidence list', async () => {
  const result = await invoke('book_evidence', { ...book, question: '무슨 책?' }, { catalog, complete: async () => ({ content: 'not-json', toolCalls: [] }) });
  assert.equal(result.status, 'failed');
});

test('eight turns append to the exact input across failures, cancellation, images and JSONB reordering', async () => {
  const { newState, modelMessages } = await import('../dist/server/index.js');
  const reorder = value => JSON.parse(JSON.stringify(value, (_, item) =>
    item && !Array.isArray(item) && typeof item === 'object' ? Object.fromEntries(Object.entries(item).reverse()) : item));
  let run = null, sent = [];
  for (let i = 0; i < 8; i++) {
    let current = newState({ turnId: String(i), sessionId: 'one', question: 'Q' + i,
      context: { tabId: 'test', surface: 'library' }, ...(i === 1 && { images: [{name:'sample',mimeType:'image/png',base64:'YQ=='}] }) }, null, 'test', run);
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
