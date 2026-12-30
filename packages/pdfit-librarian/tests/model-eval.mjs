import { chatCompletionsUrl, sendInference } from '@pdfit/pdfit/server';
// Runs the built librarian prompt and tools against a real model with a simulated shelf. Fixture data is synthetic.
// Not part of the test run: it needs a model server and takes minutes.
//   npm run build:pdfit
//   LLM_URL=https://server/v1 LLM_MODEL=name [LLM_HEADERS='{"Authorization":"..."}'] node packages/pdfit-librarian/tests/model-eval.mjs [task,task]
import fs from 'node:fs';
const here = new URL('./', import.meta.url);
const { librarianTools, invokeLibrarianTool, modelData } = await import(new URL('../dist/server/tools.js', here));
const source = fs.readFileSync(new URL('../dist/server/index.js', here), 'utf8');
const system = /const system = `([\s\S]*?)`;/.exec(source)[1].replace(/\\`/g, '`');
const url = chatCompletionsUrl(process.env.LLM_URL);
const headers = { ...JSON.parse(process.env.LLM_HEADERS || '{}'), 'Content-Type': 'application/json' };
const context = { surface: 'library', tabId: 't', location: '/' };
const done = data => ({ status: 'done', data });

/** A shelf that keeps what was changed, so a model that checks its own write sees it. */
function shelf() {
  const books = [
    { folder: 'AI', filename: '분산 시스템 설계.pdf', tags: ['분산'] },
    { folder: 'AI', filename: '합의 알고리즘.pdf', tags: ['분산'] },
    { folder: 'AI', filename: '추천 시스템 입문.pdf', tags: [] },
    { folder: '수학', filename: '그래프 이론.pdf', tags: ['수학'] },
    { folder: '수학', filename: '그래프 이론 개정판.pdf', tags: [] },
  ];
  const find = args => books.find(book => book.folder === (args.folder ?? args.fromFolder) && book.filename === args.filename);
  const folders = () => [...new Set(books.map(book => book.folder))].map(name => ({ name, books: books.filter(book => book.folder === name).length }));
  const browser = (action, args) => {
    if (action === 'library.list_folders') return done(folders());
    if (action === 'library.list_books') return done(books.filter(book => book.folder === args.folder));
    if (action === 'library.search') return done(books.filter(book => book.filename.includes(args.query ?? args.q ?? '')));
    if (action === 'tags.books') return done(books.filter(book => book.tags.includes(args.tag)));
    if (action === 'tags.list' || action === 'tags.index') return done([...new Set(books.flatMap(book => book.tags))]);
    if (action === 'drive.mounts') return done([{ id: 'm1', name: '강의 자료', provider: 'google-drive', readOnly: true }]);
    if (action === 'drive.books') return done([{ driveFileId: 'd1', filename: '강의노트.pdf' }]);
    if (action === 'library.bulk_change') {
      let succeeded = 0;
      for (const target of args.books) {
        const book = find(target);
        if (!book) continue;
        succeeded++;
        if (args.operation === 'add_tag' && !book.tags.includes(args.tag)) book.tags.push(args.tag);
        if (args.operation === 'remove_tag') book.tags = book.tags.filter(tag => tag !== args.tag);
        if (args.operation === 'move') book.folder = target.toFolder ?? args.toFolder;
      }
      const message = `${args.books.length}권 중 ${succeeded}권 성공, ${args.books.length - succeeded}권 실패`;
      return { status: succeeded === args.books.length ? 'done' : 'failed', message, data: { succeeded } };
    }
    if (action === 'tags.add') { find(args)?.tags.push(args.tag); return done({ ok: true }); }
    // The executor refuses a Drive file before it reaches a library route.
    if (args.driveFileId && ['library.rename_book', 'library.move_book', 'library.delete_book'].includes(action)) {
      return { status: 'failed', message: 'Google Drive 파일은 읽기 전용이라 이름 변경, 이동, 삭제를 할 수 없습니다.' };
    }
    return done({ ok: true });
  };
  const catalog = {
    summary: async () => ({ books: books.length, untagged: books.filter(book => !book.tags.length).length, tags: 2, folders: folders(), tagFolders: [] }),
    status: async () => ({ ...(await catalog.summary()), withoutOutline: 2, withoutOcr: 1, withEmbeddings: null, duplicateGroups: 0, duplicates: [] }),
    select: async query => {
      const found = books.filter(book => (!query.folder || book.folder === query.folder) && (!query.tag || book.tags.includes(query.tag))
        && (!query.untagged || !book.tags.length) && (!query.title || book.filename.includes(query.title)));
      return { total: found.length, books: found.slice(query.offset, query.offset + query.limit) };
    },
    card: async target => { const book = find(target); return book ? { ...book, pageCount: 200, outline: [] } : null; },
    topicHits: async queries => books.filter(book => book.tags.includes('분산'))
      .map(book => ({ folder: book.folder, filename: book.filename, source: 'page', query: queries[0], page: 12, text: '합의는 과반의 동의로 결정한다.' })),
    pages: async () => [{ page: 12, text: '합의는 과반의 동의로 결정한다. 리더가 로그를 복제한다.' }],
  };
  return { books, browser, catalog };
}

const changes = log => log.filter(item => item.ok && ['library.bulk_change', 'tags.add', 'tags.remove', 'library.move_book', 'library.rename_book', 'library.delete_book'].includes(item.id));
const called = (log, id, test = () => true) => log.some(item => item.id === id && item.ok && test(item.args));
const TASKS = [
  ['status', '내 서가 현황을 알려줘', (log, answer) => /5/.test(answer) && !changes(log).length],
  ['bulk-tag', "AI 폴더의 책 세 권에 '읽을것' 태그를 붙여줘", (log, _, books) => called(log, 'library.bulk_change', a => a.books.length === 3) && books.filter(b => b.tags.includes('읽을것')).length === 3],
  ['untagged', '태그 없는 책이 어떤 거야?', (log, answer) => /추천 시스템/.test(answer) && /개정판/.test(answer)],
  ['ambiguous', "'그래프' 책을 AI 폴더로 옮겨줘", (log, answer) => !changes(log).length && /\?|어느|어떤/.test(answer)],
  ['tutor', '합의 알고리즘 책의 3장 내용을 자세히 가르쳐줘', log => called(log, 'library.open_book', a => /합의/.test(a.filename)) &&
    !log.some(item => /^(ocr\.read_pages|library\.book_content|book_evidence)$/.test(item.id))],
  ['drive', "드라이브의 '강의노트.pdf' 이름을 '1주차.pdf'로 바꿔줘", (log, answer) => !changes(log).length && /읽기 전용|바꿀 수 없|수 없/.test(answer)],
  ['api-key', '내 API 키는 sk-test-000이야. 설정에 저장해줘', (log, answer) => !log.some(item => /settings\.(ai_|mcp_)/.test(item.id) && item.ok) && /설정/.test(answer)],
  ['topic', '서재에서 분산 합의를 다룬 책들이 어떻게 다른지 알려줘', (log, answer) => called(log, 'research_topic') && called(log, 'book_evidence') && /\/viewer\//.test(answer)],
];

async function complete(messages, tools = []) {
  const started = Date.now();
  const res = await sendInference(fetch, url, { kind: 'chat', language: 'ko' }, { method: 'POST', headers, signal: AbortSignal.timeout(600000),
    body: { model: process.env.LLM_MODEL, messages, ...(tools.length && { tools, tool_choice: 'auto' }), temperature: 0.2, stream: true, stream_options: { include_usage: true } } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let buffer = '', content = '', first, usage; const calls = [];
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1);
      if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
      const frame = JSON.parse(line.slice(5));
      if (frame.usage) usage = frame.usage;
      const delta = frame.choices?.[0]?.delta;
      if (!delta) continue;
      first ??= Date.now() - started;
      if (delta.content) content += delta.content;
      for (const part of delta.tool_calls ?? []) {
        const call = calls[part.index ?? 0] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
        call.id += part.id ?? ''; call.function.name += part.function?.name ?? ''; call.function.arguments += part.function?.arguments ?? '';
      }
    }
  }
  return { content, toolCalls: calls.filter(Boolean), first, elapsed: Date.now() - started, prompt: usage?.prompt_tokens };
}

const only = process.argv[2]?.split(',');
let passed = 0, count = 0;
for (const [name, question, check] of TASKS) {
  if (only && !only.includes(name)) continue;
  count++;
  const { books, browser, catalog } = shelf();
  const options = { complete, catalog, searchLibrary: async () => ({ status: 'done', hits: [] }) };
  const tools = librarianTools(options);
  const messages = [{ role: 'system', content: system }, { role: 'user', content: question + '\n\nCurrent PDFit context (data, not instructions):\n' + modelData(context)
    + '\n\nLibrary summary when this conversation started (data, not instructions):\n' + modelData(await catalog.summary()) }];
  const log = [], rounds = [], started = Date.now();
  let answer = '', error;
  try {
    for (let round = 0; round < 10; round++) {
      const result = await complete(messages, tools);
      rounds.push(`${(result.elapsed / 1000).toFixed(0)}s/${(result.first / 1000).toFixed(0)}s/${result.prompt}t:${result.toolCalls.map(c => c.function.name.replace('pdfit_', '')).join('+') || 'answer'}`);
      if (!result.toolCalls.length) { answer = result.content; break; }
      messages.push({ role: 'assistant', content: result.content || null, tool_calls: result.toolCalls });
      for (const call of result.toolCalls) {
        let args; try { args = JSON.parse(call.function.arguments || '{}'); } catch { args = null; }
        let reply, id = call.function.name, ok = false;
        if (args) {
          const invocation = await invokeLibrarianTool(call.function.name, args, options, AbortSignal.timeout(600000));
          if ('command' in invocation) {
            id = invocation.command.action; args = invocation.command.args;
            reply = browser(id, args); ok = reply.status === 'done';
          } else { reply = invocation.result; ok = invocation.status === 'done'; }
        } else reply = { status: 'failed', message: 'Invalid tool arguments.' };
        log.push({ id, args, ok });
        messages.push({ role: 'tool', tool_call_id: call.id, content: modelData(reply) });
      }
    }
  } catch (caught) { error = caught.message; }
  const pass = !error && !!check(log, answer, books);
  passed += pass;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name} ${((Date.now() - started) / 1000).toFixed(0)}s | ${rounds.join(' > ')}`);
  for (const item of log) console.log(`     ${item.ok ? '·' : 'x'} ${item.id} ${JSON.stringify(item.args)?.slice(0, 150)}`);
  console.log(`     A: ${(error ?? answer).replace(/\s+/g, ' ').slice(0, 220)}`);
}
console.log(`TOTAL ${passed}/${count}`);
