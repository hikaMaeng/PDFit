import test from 'node:test';
import assert from 'node:assert/strict';
import { searchPublicWeb } from '../../../packages/pdfit/dist/server/services/publicWebSearch.js';
import { bot2Tools, invokeBot2Tool } from '../../../packages/pdfit-bot2/dist/server/tools.js';
import { librarianTools, invokeLibrarianTool } from '../../../packages/pdfit-librarian/dist/server/tools.js';

const signal = new AbortController().signal;
const context = { tabId: 'tab', surface: 'viewer', book: { folder: 'private', filename: 'book.pdf' }, pageText: 'secret' };
const question = '달의 공전 주기는 얼마야?';
for (const [name, tools, invoke] of [
  ['librarian', librarianTools, (args, options) => invokeLibrarianTool('search_web', args, options, signal, question)],
  ['viewer', options => bot2Tools(options, context), (args, options) => invokeBot2Tool('search_web', args, context, options, signal, question)],
]) {
  test(name + ' offers DuckDuckGo for general questions and only sends a phrase from this turn', async () => {
    const calls = [];
    const results = { status: 'ok', matches: [{ title: '달', url: 'https://example.org/moon', snippet: '달의 공전' }] };
    const searchWeb = async (query, abort) => { calls.push(query); assert.equal(abort, signal); return results; };
    const offered = services => tools(services).find(t => t.function.name === 'search_web');
    assert.equal(offered({}), undefined);
    assert.match(offered({ searchWeb }).function.description, /DuckDuckGo/);
    assert.deepEqual(offered({ searchWeb }).function.parameters.required, ['query']);
    const ask = (args, search = searchWeb) => invoke(args, { searchWeb: search });
    assert.deepEqual(await ask({ query: '달의 공전' }), { status: 'done', result: results });
    for (const args of [{ query: 'book.pdf' }, { query: 'private secret' }, { query: ' ' }, { query: 1 }, { query: '달', note: 'secret' }]) {
      assert.equal((await ask(args)).status, 'failed');
    }
    assert.equal((await ask({ query: '달의 공전 secret 주기' })).status, 'done');
    assert.deepEqual(calls, ['달의 공전', '달의 공전 주기']);
    assert.equal((await ask({ query: '달' }, async () => ({ status: 'unavailable', matches: [] }))).status, 'failed');
    assert.equal((await ask({ query: '달' }, async () => ({ status: 'ok', matches: [] }))).status, 'done');
  });
}

const hit = (url, title) => '<a class="result__a" href="' + url + '">' + title + '</a><div class="result__snippet">A &amp; <b>B</b></div>';

test('DuckDuckGo receives only q and returns up to six distinct result links and snippets', async () => {
  const html = hit('//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fmoon&amp;rut=1', '<b>달</b>') +
    hit('https://example.org/moon', 'duplicate') + hit('javascript:alert(1)', 'script') +
    hit('https://user:pass@example.org', 'credentials') + hit('/settings', 'internal') +
    Array.from({ length: 8 }, (_, i) => hit('https://example.org/' + i, 'entry ' + i)).join('');
  const result = await searchPublicWeb('달 & 태양', signal, async (url, init) => {
    assert.equal(url.origin + url.pathname, 'https://html.duckduckgo.com/html/');
    assert.deepEqual([...url.searchParams], [['q', '달 & 태양']]);
    assert.equal(init.redirect, 'error');
    return new Response(html);
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.matches.length, 6);
  assert.deepEqual(result.matches[0], { title: '달', url: 'https://example.org/moon', snippet: 'A & B' });
  assert.equal(result.matches[5].url, 'https://example.org/4');
});

test('an empty search differs from blocked, oversized or unexpected DuckDuckGo responses', async () => {
  const run = response => searchPublicWeb('moon', signal, async () => response);
  assert.deepEqual(await run(new Response('<div class="no-results"></div>')), { status: 'ok', matches: [] });
  for (const response of [new Response('challenge', { status: 202 }), new Response(null, { status: 429 }), new Response('x'.repeat(1048577))]) {
    assert.deepEqual(await run(response), { status: 'unavailable', matches: [] });
  }
});

test('an explicit ban or a translated query cannot send text to either web search', async () => {
  const calls = [];
  const options = { searchWeb: async query => { calls.push(query); return { status: 'ok' }; } };
  for (const invoke of [
    (args, q) => invokeLibrarianTool('search_web', args, options, signal, q),
    (args, q) => invokeBot2Tool('search_web', args, context, options, signal, q),
  ]) {
    assert.equal((await invoke({ query: '플로매칭' }, '플로매칭을 설명해 줘. 웹 검색 금지.')).status, 'failed');
    assert.equal((await invoke({ query: 'flow matching' }, '플로매칭을 검색해 줘')).result.code, 'query_mismatch');
  }
  assert.deepEqual(calls, []);
});
