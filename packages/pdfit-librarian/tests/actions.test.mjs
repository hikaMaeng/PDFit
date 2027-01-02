import assert from 'node:assert/strict';
import test from 'node:test';
import { conversationFor } from '../dist/front/model/Conversation.js';
import { elapsedClock } from '../dist/front/elapsed.js';
import { actionCatalog, actionFor, validateActionArgs } from '../dist/common/actions.js';
import { approvalFor, executeBrowserAction, needsApproval } from '../dist/front/actions.js';

const tabId = '11111111-1111-4111-8111-111111111111';
const context = { tabId, surface: 'library', location: '/' };
const signal = new AbortController().signal;
const command = (action, args = {}) => ({ id: '22222222-2222-4222-8222-222222222222', action, args, kind: actionFor(action).kind, label: actionFor(action).label });
const host = { snapshot: () => context, execute: async () => ({ ok: true }) };

/** Runs `body` against an in-memory library that answers the routes the executor uses. */
async function withLibrary(files, body, override = () => undefined) {
  const original = globalThis.window;
  const writes = [], events = [];
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  globalThis.window = {
    dispatchEvent: event => { events.push(event.type); return true; },
    fetch: async (path, options) => {
      const method = options.method;
      const overridden = override(path, method, options);
      if (overridden) return overridden;
      const listing = /^\/api\/folders\/([^/]+)\/files$/.exec(path);
      if (listing && method === 'GET') return json((files[decodeURIComponent(listing[1])] ?? []).map(name => ({ name })));
      if (method !== 'GET') writes.push({ method, path: decodeURIComponent(path), body: options.body && JSON.parse(options.body) });
      return json({ ok: true });
    },
  };
  try { return await body({ writes, events }); }
  finally { globalThis.window = original; }
}

const three = ['a.pdf', 'b.pdf', 'c.pdf'].map(filename => ({ folder: 'F', filename }));

test('the catalog has unique ids and no viewer action', () => {
  assert.equal(new Set(actionCatalog.map(action => action.id)).size, actionCatalog.length);
  assert.equal(actionFor('sharing.send_tag'), undefined);
  assert.equal(actionFor('sharing.send_book').kind, 'change');
  assert.equal(actionCatalog.filter(action => /^(viewer|annotations|translation|speech|index)\./.test(action.id)).length, 0);
  assert.equal(validateActionArgs(actionFor('library.bulk_change'), { operation: 'move', books: [{ folder: 'F', filename: 'a.pdf', toFolder: 'G' }] }), true);
  assert.equal(validateActionArgs(actionFor('library.bulk_change'), { operation: 'move', books: [] }), false);
  assert.equal(validateActionArgs(actionFor('tag_folders.order'), { name: '_f', tags: ['b', 'a'] }), true);
});

test('a bulk change shows every book before anything is written, and nothing runs without approval', async () => {
  await withLibrary({ F: ['a.pdf', 'b.pdf', 'c.pdf'] }, async ({ writes, events }) => {
    const bulk = command('library.bulk_change', { operation: 'add_tag', tag: '_사서', books: three });
    const card = await approvalFor(bulk, signal);
    assert.equal(card.title, "3권 · 태그 '_사서' 붙이기");
    assert.deepEqual(card.items, ['F/a.pdf', 'F/b.pdf', 'F/c.pdf']);
    assert.equal(writes.length, 0);
    const declined = await executeBrowserAction(bulk, context, host, signal, false);
    assert.equal(declined.status, 'failed');
    assert.equal(declined.declined, true);
    assert.equal(writes.length, 0);
    const done = await executeBrowserAction(bulk, context, host, signal, true);
    assert.equal(done.status, 'done');
    assert.equal(done.message, '3권 중 3권 성공, 0권 실패');
    assert.equal(writes.length, 3);
    // The open folder list reads the tags again only on this event.
    assert.ok(events.includes('book-tags-changed'));
  });
});

test('a partly failed bulk change counts and names the failures, and a move can be undone', async () => {
  await withLibrary({ F: ['a.pdf', 'b.pdf'] }, async ({ writes, events }) => {
    const bulk = command('library.bulk_change', { operation: 'move', toFolder: 'G', books: three });
    assert.match((await approvalFor(bulk, signal)).items[2], /찾을 수 없음/);
    const result = await executeBrowserAction(bulk, context, host, signal, true);
    assert.equal(result.status, 'failed');
    assert.match(result.message, /^3권 중 2권 성공, 1권 실패: F\/c\.pdf/);
    assert.deepEqual(result.data.undo, { operation: 'move', books: [
      { folder: 'G', filename: 'a.pdf', toFolder: 'F' }, { folder: 'G', filename: 'b.pdf', toFolder: 'F' }] });
    assert.deepEqual(writes.map(write => write.body.toFolder), ['G', 'G']);
    assert.ok(events.includes('folders-changed'));
  });
});

test('a lost response leaves a bulk change unknown', async () => {
  await withLibrary({ F: ['a.pdf', 'b.pdf', 'c.pdf'] }, async () => {
    const result = await executeBrowserAction(command('library.bulk_change', { operation: 'favorite', books: three }), context, host, signal, true);
    assert.equal(result.status, 'unknown');
    assert.equal(result.data.succeeded, 2);
  }, (path, method) => method === 'PUT' && path.includes('b.pdf') ? Promise.reject(new TypeError('network')) : undefined);
});

test('an empty page text search says how much text is saved', async () => {
  const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
  const answer = path => path.startsWith('/api/search/book-content/') ? json({ hits: [] }) : path.startsWith('/api/ocr/scan/pages') ? json({ pages: [] }) : undefined;
  await withLibrary({}, async () => {
    const found = await executeBrowserAction(command('library.book_content', { folder: 'F', filename: 'a.pdf', query: 'q', scope: 'page-ocr' }), context, host, signal);
    assert.equal(found.status, 'done');
    assert.equal(found.data.savedTextPages, 0);
  }, answer);
});

test('the saved place is the one the viewer keeps', async () => {
  const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
  const sent = [];
  const answer = (path, method, options) => {
    if (path.endsWith('/page-edit')) return json({ revision: 'r1' });
    if (path !== '/api/viewer-state/F/a.pdf') return undefined;
    sent.push(options.body ? [method, JSON.parse(options.body)] : [method]);
    return json(method === 'GET' ? { page: 17, scale: 2, fitMode: 'none', viewMode: 'scroll', scrollTop: 900 } : { ok: true });
  };
  await withLibrary({}, async () => {
    const read = await executeBrowserAction(command('library.reading_progress', { folder: 'F', filename: 'a.pdf' }), context, host, signal);
    assert.equal(read.data.page, 17);
    const set = await executeBrowserAction(command('library.set_reading_progress', { folder: 'F', filename: 'a.pdf', page: 40 }), context, host, signal, true);
    assert.equal(set.status, 'done');
    assert.deepEqual(sent.map(([method]) => method), ['GET', 'GET', 'PUT']);
    // The view settings stay; only the page changes, and the old scroll offset must not override it.
    assert.deepEqual(sent[2][1], { page: 40, scale: 2, fitMode: 'none', viewMode: 'scroll', inverted: false, scrollTop: 0 });
  }, answer);
});

test('the default models are read with their names and without credentials', async () => {
  const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
  const answer = path => path === '/api/settings/ai-models/defaults' ? json({ llm: { serverId: 7, modelId: 'm1' } })
    : path === '/api/settings/ai-servers' ? json([{ id: 7, name: 'lab', headers: { Authorization: 'secret' }, llmCandidates: [{ id: 'm1', name: 'qwen' }] }]) : undefined;
  await withLibrary({}, async () => {
    const found = await executeBrowserAction(command('settings.model_defaults', {}), context, host, signal);
    assert.deepEqual(found.data.llm, { serverId: 7, modelId: 'm1', server: 'lab', model: 'qwen' });
    assert.doesNotMatch(JSON.stringify(found), /secret|Authorization/);
  }, answer);
});

test('deleting a reading plan shows which plan it is', async () => {
  const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
  const answer = path => path.startsWith('/api/calendar/month?') ? json({ history: [], plans: [
    { id: 'p1', book: { folder: 'F', filename: 'a.pdf', source: '' }, start: '2027-01-04', weekdays: [1, 3], daily: 2, total: 2 }] }) : undefined;
  await withLibrary({}, async ({ writes }) => {
    const card = await approvalFor(command('calendar.delete_plan', { id: 'p1', first: '2027-01-01' }), signal);
    assert.deepEqual(card.items, ['책: F/a.pdf', '시작: 2027-01-04', '요일: 월·수', '분량: 하루 2쪽, 전체 2쪽']);
    assert.equal(writes.length, 0);
  }, answer);
});

test('a Drive file is never renamed, moved or deleted', async () => {
  await withLibrary({}, async ({ writes }) => {
    const drive = { folder: 'mount', filename: 'note.pdf', driveFileId: 'd1' };
    const rename = await executeBrowserAction(command('library.rename_book', { ...drive, newName: 'a.pdf' }), context, host, signal);
    assert.equal(rename.status, 'failed');
    assert.match(rename.message, /읽기 전용/);
    const bulk = await executeBrowserAction(command('library.bulk_change', { operation: 'delete', books: [drive] }), context, host, signal, true);
    assert.equal(bulk.status, 'failed');
    assert.equal(writes.length, 0);
  });
});

test('deleting a tag folder asks first; adding a tag does not', async () => {
  assert.equal(needsApproval(command('tag_folders.remove', { name: '_f' })), true);
  assert.equal(needsApproval(command('tags.add', { folder: 'F', filename: 'a.pdf', tag: 't' })), false);
  assert.equal(await approvalFor(command('library.move_book', { fromFolder: 'F', toFolder: 'G', filename: 'a.pdf' }), signal), null);
  assert.deepEqual((await approvalFor(command('tag_folders.remove', { name: '_f' }), signal)).items, ['이름: _f']);
  const card = await approvalFor(command('library.delete_book', { folder: 'F', filename: 'a.pdf' }), signal);
  assert.deepEqual(card.items, ['폴더: F', '파일: a.pdf']);
  assert.equal(card.note, '삭제한 파일은 되돌릴 수 없습니다.');
});

test('moving a tag between tag folders adds first and reports a half move', async () => {
  const folders = [{ name: 'A', tags: ['t'] }, { name: 'B', tags: [] }];
  const respond = fail => (path, method) => {
    if (path === '/api/tag-folders' && method === 'GET') return new Response(JSON.stringify(folders), { headers: { 'Content-Type': 'application/json' } });
    if (fail && method === 'DELETE') return new Response('{"error":"no"}', { status: 409 });
  };
  const move = command('tag_folders.move_tag', { tag: 't', from: 'A', to: 'B' });
  await withLibrary({}, async ({ writes }) => {
    assert.equal((await executeBrowserAction(move, context, host, signal)).status, 'done');
    assert.deepEqual(writes.map(write => `${write.method} ${write.path}`), ['PUT /api/tag-folders/B/tags/t', 'DELETE /api/tag-folders/A/tags/t']);
  }, respond(false));
  await withLibrary({}, async () => {
    const result = await executeBrowserAction(move, context, host, signal);
    assert.equal(result.status, 'failed');
    assert.match(result.message, /B에는 넣었지만/);
  }, respond(true));
});

test('saved page text is read by range with a reader link per page', async () => {
  await withLibrary({}, async () => {
    const result = await executeBrowserAction(command('ocr.read_pages', { folder: 'F', filename: 'a.pdf', from: 1, to: 3 }), context, host, signal);
    assert.deepEqual(result.data.pages.map(page => page.link), ['/viewer/F/a.pdf?page=1', '/viewer/F/a.pdf?page=3']);
    assert.deepEqual(result.data.missing, [2]);
  }, path => new URL(path, 'http://x').searchParams.get('pageIndex') === '1' ? new Response(null, { status: 204 })
    : new Response('{"text":"본문"}', { headers: { 'Content-Type': 'application/json' } }));
});

test('a command for another tab does not run', async () => {
  const result = await executeBrowserAction(command('tags.list'), context, { ...host, snapshot: () => ({ ...context, tabId: 'other' }) }, signal);
  assert.equal(result.status, 'failed');
});

test('a reader tab the browser blocks is answered with a link to click', async () => {
  const blocked = { ...host, execute: async () => { throw new Error('The reader tab could not be opened.'); } };
  const result = await executeBrowserAction(command('library.open_book', { folder: 'AI', filename: 'Book (2).pdf' }), context, blocked, signal);
  assert.equal(result.status, 'done');
  assert.equal(result.data.opened, false);
  assert.equal(result.data.link, '[Book (2).pdf](/viewer/AI/Book%20%282%29.pdf)');
});

test('save a library summary with or without a book and never publish it', async () => {
  await withLibrary({}, async ({ writes, events }) => {
    for (const args of [{ body: 'summary' }, { body: 'linked', referenceBook: three[0], referencePages: [7] }]) {
      const action = command('comments.create', args);
      assert.equal((await executeBrowserAction(action, context, host, signal)).status, 'done');
      assert.deepEqual(writes.at(-1), { method: 'POST', path: '/api/library-comments?id=' + action.id, body: args });
    }
    assert.ok(events.includes('library-comments-changed'));
    assert.equal(validateActionArgs(actionFor('comments.create'), { body: 'x', quiz: {} }), false);
    assert.equal(validateActionArgs(actionFor('comments.create'), { body: 'x', visibility: 'public' }), false);
  });
});

test('draft, progress, clock and identical responses leave completed replies untouched', t => {
  const owner = {};
  const model = conversationFor(owner);
  assert.equal(conversationFor(owner), model);
  assert.notEqual(conversationFor({}), model);
  const turns = Array.from({ length: 20 }, (_, i) => ({
    id: String(i), status: 'complete', question: 'q', answer: 'a', steps: [], artifacts: [],
  }));
  const running = { ...turns[0], id: 'run', status: 'running', activity: { phase: 'generating', startedAt: 1000 } };
  const session = { id: 'first', title: 'conversation', updatedAt: '1', turns: [...turns, running] };
  model.accept(session);
  const selection = model.selection.value;
  const { rows } = selection.transcript;
  const initial = rows.value.slice();
  let rowUpdates = 0;
  const unsubscribe = initial.map(row => row.subscribe(() => { rowUpdates++; }));
  for (let i = 1; i <= 10; i++) model.question.set('a'.repeat(i));
  assert.equal(model.question.getVersion(), 10);
  for (let i = 0; i < 3; i++) model.accept(structuredClone(session));
  assert.equal(model.activity.getVersion(), 1);
  const changed = structuredClone(session);
  changed.turns.at(-1).activity.startedAt = 2000;
  model.accept(changed);
  model.working.set('running');
  assert.equal(model.activity.getVersion(), 2);
  assert.equal(rowUpdates, 0);
  assert.equal(rows.getVersion(), 1);
  assert.equal(model.selection.value, selection);
  const next = structuredClone(changed);
  next.turns.at(-1).answer = 'partial';
  model.accept(next);
  assert.equal(rowUpdates, 1);
  assert.equal(rows.getVersion(), 1);
  assert.equal(model.selection.value, selection);
  assert.equal(initial.at(-1).value.answer, 'partial');
  assert.ok(initial.slice(0, 20).every(row => row.getVersion() === 0));
  const previous = initial.at(-1).value;
  model.accept({ ...next, turns: next.turns.slice().reverse() });
  assert.equal(rows.value[0].value, previous);
  assert.equal(rows.getVersion(), 2);
  for (const off of unsubscribe) off();
});

test('session switch isolates identical turn ids and keeps corrections and incomplete retries visible', () => {
  const model = conversationFor({});
  const item = { id: 'a', question: 'original', answer: 'first', status: 'complete',
    steps: [], artifacts: [{ id: 'quiz', kind: 'quiz', title: 'quiz', data: { choices: ['a'] } }] };
  const session = { id: 'one', title: 'title', turns: [item], updatedAt: '1' };
  model.accept(session);
  const old = model.selection.value.transcript.rows.value[0];
  const correction = structuredClone(session);
  correction.turns[0].artifacts[0].data.choices[0] = 'b';
  model.accept(correction);
  assert.equal(old.value.artifacts[0].data.choices[0], 'b');
  model.accept({ ...session, id: 'two', turns: [{ ...item, status: 'incomplete' }] });
  const current = model.selection.value.transcript.rows.value[0];
  assert.notEqual(current, old);
  assert.equal(model.selection.value.rewrite, 'original');
  model.accept(null);
  assert.equal(model.selection.value, null);
  assert.equal(model.activity.value, undefined);
});

test('prefill clock ignores server clock skew and survives progress, first token and repeated polls', t => {
  let now = 300;
  t.mock.method(performance, 'now', () => now);
  const model = conversationFor({});
  const accept = (startedAt, elapsedMs, prefill) => model.accept({ id: 'session', title: 'test', turns: [
    { id: 'run', status: 'running', activity: { phase: 'generating', startedAt, elapsedMs, prefill } },
  ] });
  const seconds = () => elapsedClock(model.activity.value.localStart).seconds();
  const future = Date.now() + 120000;
  accept(future, 0, 'waiting');
  assert.equal(seconds(), 0);
  now += 3000;
  assert.equal(seconds(), 3);
  accept(future, 2900, 42);
  assert.equal(seconds(), 3);
  now += 1000;
  accept(future, 3900, undefined);
  assert.equal(seconds(), 4);
  accept(future, 4100, undefined);
  assert.equal(model.activity.getVersion(), 3);
  accept(100, 12500, 'waiting');
  assert.equal(seconds(), 12);
  now += 500;
  assert.equal(seconds(), 13);
});

test('visible elapsed clock stops on hide, catches up on return and stops on unsubscribe', t => {
  const previous = globalThis.document;
  const page = Object.assign(new EventTarget(), { hidden: false });
  globalThis.document = page;
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  t.mock.method(performance, 'now', () => Date.now());
  const clock = elapsedClock(1000);
  const ticks = [];
  const off = clock.subscribe(() => ticks.push(clock.seconds()));
  for (let i = 0; i < 5; i++) t.mock.timers.tick(1000);
  assert.deepEqual(ticks, [0, 1, 2, 3, 4, 5]);
  page.hidden = true;
  page.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(2000);
  assert.equal(ticks.at(-1), 5);
  page.hidden = false;
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(ticks.at(-1), 7);
  off();
  t.mock.timers.tick(5000);
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(ticks.at(-1), 7);
});

test('the tag catalog keeps book edits and folder reads without folder-wide removal', () => {
  assert.equal(actionFor('tags.clear_folder'), undefined);
  for (const id of ['tags.folder', 'tags.remove', 'tags.auto_folder', 'tags.delete_all']) assert.ok(actionFor(id));
});
