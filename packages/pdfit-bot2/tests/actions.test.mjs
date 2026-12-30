import assert from 'node:assert/strict';
import test from 'node:test';
import { conversationFor } from '../dist/front/model/Conversation.js';
import { elapsedClock } from '../dist/front/elapsed.js';
import { actionCatalog, actionFor, isActionAvailable, validateActionArgs, validateActionContext } from '../dist/common/actions.js';
import { executeBrowserAction, readPageText } from '../dist/front/actions.js';
import { parseBot2Context } from '../dist/common/protocol/bot2/index.js';
import { alignOutlineRows } from '../dist/front/outlineAlign.js';

const tabId = '11111111-1111-4111-8111-111111111111';
const commandId = '22222222-2222-4222-8222-222222222222';
const book = { folder: 'Science', filename: 'Test.pdf' };
const context = { tabId, surface: 'viewer', book, page: 2, pageCount: 100, revision: 'r1', viewer: { access: 'local' } };
const signal = new AbortController().signal;
const command = (action, args = {}) => ({ id: commandId, action, args, kind: actionFor(action).kind, label: actionFor(action).label });

test('calendar registration uses the live book, local day and editor defaults, and reports only successful saves', async () => {
  const previous = globalThis.window;
  const calls = [];
  const live = { ...context, viewer: { ...context.viewer, today: '2026-12-27', readingBook: { ...book, source: '' } } };
  const host = { snapshot: () => live };
  globalThis.window = { confirm: () => false, fetch: async (path, init) => {
    calls.push([path, JSON.parse(init.body)]);
    return new Response(null, { status: calls.length === 1 ? 204 : 409 });
  } };
  try {
    const saved = await executeBrowserAction(command('calendar.plan'), live, host, signal);
    assert.equal(saved.status, 'done');
    const plan = { book: live.viewer.readingBook, start: '2026-12-27', weekdays: [0, 1, 2, 3, 4, 5, 6], daily: 10, total: 100 };
    assert.deepEqual(calls, [['/api/calendar/plans', plan]]);
    assert.deepEqual(JSON.parse(JSON.stringify(saved.data)), plan);
    const changed = { snapshot: () => ({ ...live, book: { ...book, filename: 'Other.pdf' } }) };
    assert.equal((await executeBrowserAction(command('calendar.plan'), live, changed, signal)).status, 'failed');
    assert.equal((await executeBrowserAction(command('calendar.delete_plan', { id: tabId }), live, host, signal)).status, 'failed');
    assert.equal(calls.length, 1);
    assert.equal((await executeBrowserAction(command('calendar.plan'), live, host, signal)).status, 'failed');
    assert.equal(calls.length, 2);
  } finally { globalThis.window = previous; }
});

test('calendar uses the reading history identity for Drive and counts an explicitly selected book separately', async () => {
  const previous = globalThis.window;
  const calls = [];
  const readingBook = { ...book, source: 'drive:file' };
  const live = { ...context, book: { ...book, folder: tabId, driveFileId: 'file' }, viewer: { access: 'free-drive', readingBook } };
  const run = (action, args) => executeBrowserAction(command(action, args), live, { snapshot: () => live }, signal);
  globalThis.window = { fetch: async (path, init) => {
    calls.push([path, JSON.parse(init.body)]);
    return path.endsWith('/count') ? Response.json(43) : new Response(null, { status: 204 });
  } };
  try {
    const schedule = { start: '2026-12-28', weekdays: [1, 3, 5], daily: 5 };
    assert.equal((await run('calendar.count')).data, 43);
    assert.equal((await run('calendar.plan', schedule)).status, 'done');
    const other = { ...book, filename: 'Other.pdf', source: '' };
    assert.equal((await run('calendar.plan', { ...schedule, ...other, id: commandId })).status, 'done');
    assert.deepEqual(calls, [
      ['/api/calendar/count', readingBook],
      ['/api/calendar/plans', { book: readingBook, ...schedule, total: 100 }],
      ['/api/calendar/count', other],
      ['/api/calendar/plans', { book: other, ...schedule, total: 43, id: commandId }],
    ]);
  } finally { globalThis.window = previous; }
});

test('catalog action ids are unique and contract validation accepts only declared inputs', () => {
  assert.equal(new Set(actionCatalog.map(action => action.id)).size, actionCatalog.length);
  assert.equal(validateActionArgs(actionFor('library.rename_book'), { folder: 'Science', filename: 'old.pdf', newName: 'new.pdf' }), true);
  assert.equal(validateActionArgs(actionFor('library.upload_pdf'), { folder: 'Science', attachment: 1 }), true);
  assert.equal(validateActionArgs(actionFor('library.upload_pdf'), { folder: 'Science', attachment: 1, base64: 'generated' }), false);
  assert.equal(validateActionArgs(actionFor('library.rename_book'), { newName: 'other.txt' }), false);
  assert.equal(validateActionArgs(actionFor('settings.server_edit'), { id: 1, expectedVersion: 'v1', headers: { Authorization: 'secret' } }), false);
  assert.equal(validateActionArgs(actionFor('viewer.edit_pdf'), { page: 3, operation: 'replace', attachment: 2 }), true);
  assert.equal(validateActionArgs(actionFor('viewer.edit_pdf'), { page: 3, operation: 'replace', imageBase64: 'not-reader-input' }), false);
  assert.equal(validateActionArgs(actionFor('ocr.read'), { page: 0 }), false);
  assert.equal(validateActionArgs(actionFor('outline.save'), { entries: [{ key: '0', title: 'Chapter', depth: 0, page: null }] }), true);
  assert.equal(validateActionArgs(actionFor('outline.save'), { entries: [{ key: '0', title: 'Chapter', depth: 0, page: '3' }] }), false);
  assert.equal(validateActionArgs(actionFor('viewer.outline'), { offset: 100,limit: 50 }), true);
  assert.equal(validateActionArgs(actionFor('viewer.outline'), { limit: 101 }), false);
  assert.equal(validateActionArgs(actionFor('study.preview_image'), { source: 'panel', panel: 0, section: '2', revision: 'r1' }), true);
  assert.equal(validateActionArgs(actionFor('study.preview_image'), { source: 'task', id: 'a', url: 'http://remote' }), false);
  assert.equal(validateActionArgs(actionFor('settings.model_candidate_save'), {serverId:1,expectedVersion:'v1',candidate:{role:'tts',name:'voice',voice:'alloy'}}), true);
  assert.equal(validateActionArgs(actionFor('settings.mcp_create'), {name:'test',url:'http://local.dev',token:'secret'}), false);
  const drive={...context,book:{...book,driveFileId:'drive-file'},viewer:{access:'free-drive',readOnly:true}};
  assert.equal(isActionAvailable(actionFor('viewer.edit_pdf'),drive),false);
  assert.equal(isActionAvailable(actionFor('viewer.clip_create'),drive),true);
  assert.equal(validateActionContext(actionFor('viewer.open'),{panel:'ocr'},drive),false);
  assert.equal(validateActionContext(actionFor('viewer.open'),{panel:'comments'},drive),true);
  assert.equal(validateActionContext(actionFor('ocr.read'),{page:1},drive),false);
  assert.equal(validateActionContext(actionFor('ocr.read'),{folder:'Local',filename:'Another.pdf',page:1},drive),true);
});

test('index edit retains existing page remapping and comic preview reads only its declared image route', async () => {
  const original = globalThis.window;
  const requests = [];
  const index = { firstPdfPage: 5, entries: [], pageMap: [[1, 4], [100, 5]] };
  globalThis.window = {
    dispatchEvent: () => true,
    fetch: async (path, options) => {
      requests.push({ path, options });
      if (path.startsWith('/api/study-comics/')) return new Response(Uint8Array.of(1, 2, 3), { headers: { 'Content-Type': 'image/png' } });
      return Response.json({ stored: { revision: 'revision1', index } });
    },
  };
  const host = { snapshot: () => context, execute: async () => true };
  try {
    const result = await executeBrowserAction(command('index.save', { firstPdfPage: 5, entries: [], expectedRevision: 'revision1' }), context, host, signal);
    assert.equal(result.status, 'done');
    assert.deepEqual(JSON.parse(requests[1].options.body).index.pageMap, index.pageMap);
    const preview = await executeBrowserAction(command('study.preview_image', { source: 'candidate', section: '2', revision: 'r1', page: 2, attempt: 'candidate1' }), context, host, signal);
    assert.equal(preview.status, 'done');
    assert.equal(preview.data.imageBase64, 'AQID');
    assert.equal(preview.data.mimeType, 'image/png');
    assert.match(requests[2].path, /^\/api\/study-comics\/editor\/candidate\/2\?/);
    assert.equal(new URLSearchParams(requests[2].path.split('?')[1]).get('attempt'), 'candidate1');
  } finally { globalThis.window = original; }
});

test('outline matcher fills only unique exact saved OCR evidence and keeps existing links', () => {
  const rows = [
    { key: '0', title: 'Linked introduction', depth: 0, page: 4 },
    { key: '1', title: 'Agent design', depth: 0, page: null },
    { key: '2', title: 'Ambiguous topic', depth: 0, page: null },
    { key: '3', title: 'Missing evidence', depth: 0, page: null },
    { key: '4', title: 'Later chapter', depth: 0, page: 20 },
  ];
  const pages = [
    { page: 2, text: 'Table of Contents\nAgent design\nAmbiguous topic\nMissing evidence' },
    { page: 7, text: 'Agent\ndesign\nDetailed explanation.' },
    { page: 8, text: 'Ambiguous topic' },
    { page: 9, text: 'Ambiguous topic' },
    { page: 25, text: 'Missing evidence' },
  ];
  const result = alignOutlineRows(rows, pages);
  // A repeated exact heading resolves to its first body page, in outline order.
  assert.deepEqual(result.rows.map(row => row.page), [4, 7, 8, null, 20]);
  assert.deepEqual(result.unresolved.map(item => item.title), ['Missing evidence']);
  assert.equal(rows[1].page, null);
});

test('outline alignment skips contents and chapter lists, links chapters and corrects a listed page', () => {
  const row = (key, title, depth, page = null) => ({ key, title, depth, page });
  const rows = [
    row('0', '1장. 그래프의 이해', 0), row('0.0', '1.1 그래프란 무엇인가?', 1, 8), row('0.1', '1.2 인공지능과 그래프', 1), row('0.2', '1.3 언어모형과 그래프', 1),
    row('1', '2장. 그래프의 활용', 0), row('1.0', '2.1 검색 엔진의 시작', 1), row('1.1', '2.2 추천 시스템', 1),
  ];
  const listing = (chapter, names) => [chapter, ...names].join('\n');
  const first = ['1.1. 그래프란 무엇인가?', '1.2. 인공지능과 그래프', '1.3. 언어모형과 그래프'];
  const second = ['2.1. 검색 엔진의 시작', '2.2. 추천 시스템'];
  const pages = [
    { page: 6, text: '목차\n' + [...first, ...second].map((line, i) => `${line}    ${10 + i * 4}`).join('\n') },
    { page: 8, text: listing('그래프의 이해', first) },
    { page: 10, text: '앞선 설명이 이어진다.\n1.1. 그래프란 부엇인가?\n본문' },
    { page: 16, text: '1.2. 인공지능과 그래프\n본문' },
    { page: 17, text: '1. 그래프의 이해    17\n본문' },
    { page: 20, text: '1.3.언어모형과 그래프\n1.3.1. 세부 방법\n본문' },
    { page: 27, text: listing('그래프의 활용', second) },
    { page: 28, text: '2\n그래프의 활용\n본문을 시작한다.\n2.1. 검색 엔진의 시작' },
    { page: 37, text: '2.2. 추천 시스템\n본문' },
  ];
  const result = alignOutlineRows(rows, pages);
  assert.deepEqual(result.rows.map(item => item.page), [8, 10, 16, 20, 27, 28, 37]);
  assert.deepEqual(result.corrected, ['0.0']);
  assert.deepEqual(result.unresolved, []);
});

test('browser executor protects stale revisions, denies an unapproved delete, and reports jobs pending', async () => {
  const original = globalThis.window;
  const requests = [];
  globalThis.window = {
    dispatchEvent: () => true,
    fetch: async (path, options) => {
      requests.push({ path, options });
      return Response.json({ job: { id: 'scan1', status: 'running' } }, { status: 202 });
    },
  };
  try {
    const stale = { snapshot: () => ({ ...context, revision: 'r2' }), execute: async () => true };
    assert.equal((await executeBrowserAction(command('ocr.scan_document', { startPage: 1 }), context, stale, signal)).status, 'failed');
    const host = { snapshot: () => context, execute: async () => true };
    let asked = false;
    const denied = await executeBrowserAction(command('library.delete_book'), context, host, signal, async (message, abort) => {
      assert.equal(abort, signal);
      assert.match(message, /Test.pdf/);
      asked = true;
      return false;
    });
    assert.equal(asked, true);
    const missing = await executeBrowserAction(command('library.delete_book'), context, host, signal);
    assert.match(missing.message, /declined/);
    let current = context;
    const changed = await executeBrowserAction(command('library.delete_book'), context, { snapshot: () => current },
      signal, async () => { current = { ...context, revision: 'r2' }; return true; });
    assert.match(changed.message, /target changed/);
    assert.equal(denied.status, 'failed');
    assert.match(denied.message, /declined/);
    assert.equal(requests.length, 0);
    const job = await executeBrowserAction(command('ocr.scan_document', { startPage: 1 }), context, host, signal);
    assert.equal(job.status, 'pending');
    assert.equal(requests[0].path, '/api/ocr/scan');
    assert.equal(requests[0].options.headers.get('X-Pdfit-Page-Revision'), 'r1');
    assert.deepEqual(JSON.parse(requests[0].options.body), { ...book, startPage: 1 });
  } finally { globalThis.window = original; }
});

test('settings and drive projections never return sensitive provider fields', async () => {
  const original = globalThis.window;
  globalThis.window = {
    confirm: () => true,
    fetch: async path => Response.json(path.includes('/api/settings/') ? [{ id: 1, name: 'Model server', url: 'http://secret.invalid/', headers: { Authorization: 'secret' }, connectionVersion: 'v1', mediaCandidates: [{ id: 'tts', name: 'voice', role: 'tts', token: 'secret' }] }] : {
      accounts: [{ id: 'account', name: 'Drive', token: 'secret', resourceKey: 'secret' }], mounts: [],
    }),
  };
  try {
    const host = { snapshot: () => context, execute: async () => true };
    const settings = await executeBrowserAction(command('settings.model_list'), context, host, signal);
    assert.equal(settings.status, 'done');
    assert.deepEqual(settings.data, [{ id: 1, name: 'Model server', connectionVersion: 'v1',hasCredentials:true, mediaCandidates: [{ id: 'tts', name: 'voice', role: 'tts' }] }]);
    const drive = await executeBrowserAction(command('drive.mounts'), context, host, signal);
    assert.deepEqual(drive.data, { accounts: [{ id: 'account', name: 'Drive' }], mounts: [] });
    assert.ok(!JSON.stringify([settings, drive]).includes('secret'));
  } finally { globalThis.window = original; }
});

test('alignment saves the unlinked visible outline even when no stored outline exists', async () => {
  const original = globalThis.window;
  const rows = [{ key: '0', title: 'Agent design', depth: 0, page: null }];
  let stored = null;
  let writes = 0;
  let invalidations = 0;
  globalThis.window = {
    fetch: async (path, options) => {
      if (path.startsWith('/api/outlines/')) {
        if (options.method === 'PUT') { stored = JSON.parse(options.body); writes++; }
        return stored ? Response.json(stored) : Response.json({ error: 'No stored outline.' }, { status: 404 });
      }
      if (path.startsWith('/api/ocr/scan/pages')) return Response.json({ pages: [6], blankPages: [] });
      if (path.startsWith('/api/ocr/page?')) return Response.json({ text: 'Agent design\nUse a workflow.' });
      throw new Error('Unexpected route');
    },
  };
  try {
    const host = {
      snapshot: () => context,
      execute: async action => {
        if (action === 'viewer.outline') return { status: 'ok', source: 'yes24', saved: false, entries: rows, needsLoad: false, pending: null };
        if (action === 'host.invalidate') invalidations++;
      },
    };
    const receipt = await executeBrowserAction(command('outline.align'), context, host, signal);
    assert.equal(receipt.status, 'done');
    assert.equal(receipt.data.matched, 1);
    assert.deepEqual(stored.entries, [{ ...rows[0], page: 7 }]);
    assert.equal(writes, 1);
    assert.equal(invalidations, 1);
  } finally { globalThis.window = original; }
});

test('outline alignment preserves verified partial results and queues missing OCR without a false success', async () => {
  const original=globalThis.window;
  const rows=[{key:'0',title:'Agent design',depth:0,page:null},{key:'1',title:'Missing section',depth:0,page:null}];
  let stored=null;
  let scanned=false;
  let currentJob=null;
  const host={snapshot:()=>({...context,pageCount:10}),execute:async action=> {
    if(action==='viewer.outline') return {status:'ok',entries:stored?.entries??rows,needsLoad:false,pending:null};
    if(action==='host.match_outline')return {status:'ok',entries:[{...rows[0],page:7},rows[1]]};
  }};
  globalThis.window={fetch:async(path,options)=>{
    if(path.startsWith('/api/outlines/')){
      if(options.method==='PUT'){if(!stored)assert.equal(options.headers.get('If-None-Match'),'*');stored=JSON.parse(options.body);}
      return stored?Response.json(stored):Response.json({error:'No stored outline.'},{status:404});
    }
    if(path.startsWith('/api/ocr/scan/pages'))return Response.json({pages:[6],blankPages:[]});
    if(path.startsWith('/api/ocr/page?'))return Response.json({text:'Agent design'});
    if(path.startsWith('/api/ocr/scan?'))return Response.json({job:currentJob});
    if(path==='/api/ocr/scan'&&options.method==='POST'){
      scanned=true;assert.equal(JSON.parse(options.body).startPage,1);currentJob={id:'job',status:'running',startPage:1};return Response.json({job:currentJob},{status:202});
    }
    throw new Error('Unexpected route');
  }};
  try {
    const pending=await executeBrowserAction(command('outline.align'),{...context,pageCount:10},host,signal);
    assert.equal(pending.status,'pending');assert.equal(pending.data.linked,1);assert.equal(pending.data.unresolved,1);assert.equal(pending.data.resumeAction,'outline.align');assert.ok(scanned);
    assert.deepEqual(stored.entries,[{...rows[0],page:7},rows[1]]);
    assert.match(pending.data.outlineVersion,/^[a-f0-9]{64}$/);
    const unchanged = structuredClone(stored.entries);
    stored.entries[1].title = 'Edited during scan';
    const conflict = await executeBrowserAction(command('outline.align',{scanMissing:false,expectedOutline:pending.data.outlineVersion}),{...context,pageCount:10},host,signal);
    assert.equal(conflict.status,'failed');
    assert.match(conflict.message,/changed while the OCR job/);
    stored.entries = unchanged;
    currentJob={id:'job',status:'failed',startPage:1};scanned=false;
    const incomplete=await executeBrowserAction(command('outline.align'),{...context,pageCount:10},host,signal);
    assert.equal(incomplete.status,'failed');assert.equal(incomplete.data.unresolved,1);assert.equal(scanned,false);
  }finally{globalThis.window=original;}
});

test('MCP refresh uses existing credentials only on the existing address without returning endpoint credentials', async()=>{
  const original=globalThis.window;
  let write;
  const endpoint='http://local.dev/tools?access=secret';
  globalThis.window={fetch:async(path,options)=>{
    if(path==='/api/settings/mcp')return Response.json([{id:'mcp1',revision:'v1',name:'Service',url:endpoint,hasToken:true,selected:[],tools:[]}]);
    if(path==='/api/settings/mcp/mcp1'){write=JSON.parse(options.body);return Response.json({id:'mcp1',revision:'v2',name:'Service',url:endpoint,hasToken:true,token:'secret',selected:[],tools:[]});}
    throw Error('Unexpected route');
  }};
  try {
    const host={snapshot:()=>context,execute:async()=>true};
    const refresh=await executeBrowserAction(command('settings.mcp_refresh',{id:'mcp1',revision:'v1'}),context,host,signal);
    assert.equal(refresh.status,'done');assert.equal(write.url,endpoint);assert.equal(write.token,undefined);assert.ok(!JSON.stringify(refresh).includes('secret'));
    write=undefined;
    const moved=await executeBrowserAction(command('settings.mcp_edit',{id:'mcp1',revision:'v1',name:'Service',url:'http://other.dev'}),context,host,signal);
    assert.equal(moved.status,'failed');assert.equal(write,undefined);
  }finally{globalThis.window=original;}
});

test('a chapter is read in one action and the page on screen travels with the request', async () => {
  const original = globalThis.window;
  const reads = [];
  globalThis.window = { fetch: async path => {
    const page = Number(new URL(path, 'http://reader').searchParams.get('pageIndex')) + 1;
    reads.push(page);
    return page === 3 ? new Response(null, { status: 204 }) : Response.json({ text: `page ${page}` });
  }, confirm: () => true };
  try {
    const context = { surface: 'viewer', tabId: '33333333-3333-4333-8333-333333333333', book, page: 2, pageCount: 4, revision: 'r1' };
    const host = { snapshot: () => context, execute: async () => ({}) };
    const result = await executeBrowserAction(command('ocr.read_pages', { from: 2, to: 9 }), context, host, new AbortController().signal);
    assert.equal(result.status, 'done');
    assert.deepEqual(result.data.pages, [{ page: 2, text: 'page 2' }, { page: 4, text: 'page 4' }]);
    assert.deepEqual(result.data.missing, [3]);
    assert.equal(result.data.to, 4);
    assert.deepEqual(reads, [2, 3, 4]);
    assert.equal(await readPageText(context, new AbortController().signal), 'page 2');
    assert.equal(await readPageText({ ...context, page: 3 }, new AbortController().signal), undefined);
    assert.equal(parseBot2Context({ ...context, pageText: 'page 2' }).pageText, 'page 2');
    assert.equal(parseBot2Context({ ...context, pageText: 'x'.repeat(20000) }), null);
  } finally { globalThis.window = original; }
});

test('viewer.robo takes the feedback and reader card operations and refuses malformed arguments', () => {
  const spec = actionFor('viewer.robo');
  const valid = args => validateActionArgs(spec, args);
  for (const operation of ['state', 'like', 'dislike', 'clear_rating', 'dismiss', 'undo_dismiss', 'card', 'card_close', 'card_remove', 'reflect']) {
    assert.equal(valid({ operation }), true, operation);
  }
  assert.equal(valid({ operation: 'like', reasons: ['fresh', 'fun'], note: '예시를 더 들어 줘' }), true);
  assert.equal(valid({ operation: 'card_add', text: '짧게 말해', when: 'line', scope: 'reader' }), true);
  assert.equal(valid({ operation: 'card_edit', guideId: '12', text: '짧게 말해' }), true);
  assert.equal(valid({ operation: 'like', reasons: ['boring'] }), false);
  assert.equal(valid({ operation: 'like', note: 'x'.repeat(301) }), false);
  assert.equal(valid({ operation: 'card_add', text: 'x'.repeat(201) }), false);
  assert.equal(valid({ operation: 'card_add', text: '짧게', when: 'page' }), false);
  assert.equal(valid({ operation: 'card_edit', guideId: '0x1' }), false);
  assert.equal(valid({ operation: 'rate' }), false);
  for (const word of ['like', 'dislike', 'dismiss', 'undo_dismiss', 'card_add', 'reflect', 'offtopic']) assert.ok(spec.description.includes(word), word);
});

test('the saved reading place is the one the viewer keeps, and the open book is moved on screen', async () => {
  const original = globalThis.window;
  const requests = [], executed = [];
  globalThis.window = {
    dispatchEvent: () => true,
    fetch: async (path, options) => {
      requests.push({ path, method: options.method, revision: options.headers.get('X-Pdfit-Page-Revision'), body: options.body });
      if (path.endsWith('/page-edit')) return Response.json({ revision: 'r9' });
      return Response.json(options.method === 'PUT' ? { ok: true } : { page: 17, scale: 1.5, fitMode: 'width', viewMode: 'scroll', inverted: true, scrollTop: 900 });
    },
  };
  const host = { snapshot: () => context, execute: async (action, args) => { executed.push([action, args]); return { page: args.page }; } };
  try {
    const read = await executeBrowserAction(command('library.reading_progress'), context, host, signal);
    assert.equal(read.status, 'done');
    assert.equal(read.data.page, 17);
    assert.deepEqual(requests.map(request => request.path), ['/api/viewer-state/Science/Test.pdf']);

    requests.length = 0;
    assert.equal((await executeBrowserAction(command('library.set_reading_progress', { page: 30 }), context, host, signal)).status, 'done');
    assert.deepEqual(executed, [['viewer.navigate', { page: 30 }]]);
    assert.equal(requests.length, 0);

    assert.equal((await executeBrowserAction(command('library.set_reading_progress', { folder: 'Math', filename: 'Other.pdf', page: 5 }), context, host, signal)).status, 'done');
    const write = requests.find(request => request.method === 'PUT');
    assert.equal(write.path, '/api/viewer-state/Math/Other.pdf');
    assert.equal(write.revision, 'r9');
    assert.deepEqual(JSON.parse(write.body), { page: 5, scale: 1.5, fitMode: 'width', viewMode: 'scroll', inverted: true, scrollTop: 0 });
    assert.equal(executed.length, 1);
  } finally {
    globalThis.window = original;
  }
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
  model.accept({ ...session, id: 'two', turns: [{ ...item, status: 'incomplete', interruption: { reason: 'worker_expired', round: 3 } }] });
  const current = model.selection.value.transcript.rows.value[0];
  assert.notEqual(current, old);
  assert.equal(model.selection.value.rewrite, 'original');
  assert.equal(current.value.interruption.round, 3);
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
