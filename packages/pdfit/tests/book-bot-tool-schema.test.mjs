import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesToolRule } from '../dist/common/protocol/book-bot/toolSchema.js';
import { viewerOperations } from '../dist/common/protocol/book-bot/operation.js';
import { bookBotSearchTools, runBookAgent } from '../dist/server/book-bot/agent.js';
import { createBookBotLibraryTools } from '../dist/server/book-bot/libraryTools.js';
import { searchDuckDuckGo } from '../dist/server/book-bot/webSearch.js';
import { normalizeBookBotOtherCitations } from '../dist/server/book-bot/answerText.js';
import { bookBotWebCitationUrls } from '../dist/front/components/book-bot/pageCitations.js';

const book = { folder: 'Fixture', filename: 'Manual.pdf' };
const outline = [{ key: '1', title: 'Chapter', depth: 0, page: 2 }];
const rect = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };

function setup(fileRevision = 'revision') {
  const dispatched = [];
  const tools = createBookBotLibraryTools({
    ocr: {
      pdfPageCount: async () => 40,
      getCachedPage: async () => ({ text: 'Old line' }),
      renderPageImage: async () => ({ width: 100, height: 100 }),
      readPdfOutline: async () => outline,
    },
    index: { read: async () => ({ index: { firstPdfPage: 1, entries: [] } }) },
    getClip() {}, getPdfFile() {}, lookupYes24() {}, requestScan() {},
    translation: {
      read: async () => ({ languages: { source: 'ko', target: 'en' } }),
    },
    edits: {
      supports: { clip: true, comment: true, index: true, 'index-reset': true, ocr: true, outline: true, translation: true },
      prepare: async (_book, change) => { dispatched.push(change); return { change }; },
      prepareTranslation: async (request) => { dispatched.push(request); return { change: { kind: 'translation' } }; },
    },
    operations: {
      available: () => true,
      read: async (_book, operation) => { dispatched.push(operation); return { status: 'read' }; },
      prepare: async (_book, operation) => { dispatched.push(operation); return {}; },
    },
  }, { markEditApplied() {}, listClips() {} }, book, 'Manual', 'Apply the requested change', outline,
  fileRevision, null, { viewer: {} });
  const searches = bookBotSearchTools({ searchBook() {}, searchLibraryOcr() {}, searchWeb: searchDuckDuckGo });
  const catalogue = new Map(JSON.parse(JSON.stringify([...tools.tools, ...searches])).map(({ function: fn }) => [fn.name, fn]));
  return { tools, catalogue, dispatched };
}

test('the full Bot tool catalogue publishes every enabled action, including each operation description', async () => {
  const { catalogue, tools, dispatched } = setup();
  assert.equal(catalogue.size, 21);
  assert.deepEqual(bookBotSearchTools({ searchWeb: searchDuckDuckGo }).map(({ function: fn }) => fn.name), ['search_web']);
  for (const name of ['search_library_ocr', 'search_web']) {
    assert.equal(matchesToolRule(catalogue.get(name).parameters, { query: 'a passage' }), true);
    assert.equal(matchesToolRule(catalogue.get(name).parameters, { query: ' ' }), false);
  }
  for (const [name, operations] of Object.entries(viewerOperations)) {
    const definition = catalogue.get(name);
    for (const [action, spec] of Object.entries(operations)) {
      assert.ok(definition.description.includes(spec.description), name + '.' + action);
      assert.ok(definition.parameters.properties.action.enum.includes(action), name + '.' + action);
    }
  }
  for (const [name, { description, parameters }] of catalogue) {
    const actions = parameters.properties.action?.enum;
    for (const action of actions ?? [undefined]) {
      const args = { ...(action && { action }), extra: 'unadvertised' };
      assert.equal(matchesToolRule(parameters, args), false, name + '.' + action);
      if (tools.tools.some(entry => entry.function.name === name)) {
        assert.equal((await tools.invoke(name, args)).error, 'invalid_arguments', name + '.' + action);
      }
      if (action) assert.ok(description.includes(action + ': '));
    }
  }
  assert.deepEqual(dispatched, []);
  const readonly = setup(null).catalogue;
  assert.deepEqual(readonly.get('book_index').parameters.properties.action.enum, ['read']);
  assert.doesNotMatch(readonly.get('book_index').description, /import_ocr|reset:/);
  assert.equal(readonly.has('edit_book_outline'), false);
});

test('library OCR tool returns the book and citation with each chunk and tracks pages of the open book only', async () => {
  const hit = (folder, page, scope = 'page-ocr') => ({ folder, filename: book.filename, page, scope, snippet: `${folder} excerpt` });
  const calls = [];
  const { addedPages, answer } = await runBookAgent({
    book, messages: [], store: {}, fits: () => true, countMaterial: () => 42,
    searchLibraryOcr: async (query) => {
      assert.equal(query, 'a passage');
      return { status: 'indexing', hits: [hit(book.folder, 7), hit('Other & More', 8), hit('Other & More', 9, 'clip-ocr')] };
    },
    onToolActivity: (activity) => calls.push(activity),
    complete: async (messages) => {
      if (!messages.length) return { content: '', toolCalls: [{ id: 'call', type: 'function', function: {
        name: 'search_library_ocr', arguments: '{"query":" a passage "}',
      } }] };
      const result = JSON.parse(messages.at(-1).content);
      assert.equal(result.retrievalStatus, 'indexing');
      assert.deepEqual(result.matches, [
        { book: { ...book, title: 'Manual' }, scope: 'page-ocr', page: 7, text: 'Fixture excerpt',
          viewerUrl: '/viewer/Fixture/Manual.pdf?page=7', citation: '[PDF p. 7]' },
        { book: { folder: 'Other & More', filename: book.filename, title: 'Manual' }, scope: 'page-ocr', page: 8,
          text: 'Other & More excerpt', viewerUrl: '/viewer/Other%20%26%20More/Manual.pdf?page=8',
          citation: '[Manual p. 8](/viewer/Other%20%26%20More/Manual.pdf?page=8)' },
      ]);
      return { content: result.matches[1].viewerUrl, toolCalls: [] };
    },
  });
  assert.deepEqual(addedPages, [{ page: 7, tokens: 42 }]);
  assert.equal(answer, '[Manual p. 8](/viewer/Other%20%26%20More/Manual.pdf?page=8)');
  assert.deepEqual(calls.at(-1), { step: 1, name: 'search_library_ocr', status: 'done', resultCount: 2 });
});

test('DuckDuckGo results become scoped citations and an upstream challenge stays distinct from no matches', async () => {
  const target = 'https://example.org/article_(example)?first=1&second=2';
  const html = `<a class="result__a" href="//duckduckgo.com/y.js?ad_domain=ad.example">Ad</a>
    <a href="//duckduckgo.com/l/?uddg=${encodeURIComponent(target)}&amp;rut=test" class="result__a">A &amp; B</a>
    <a class="result__snippet">An <b>example</b> snippet.</a>
    <a class="result__a" href="${target.replace('&', '&amp;')}">Duplicate</a>
    <a class="result__a" href="javascript:ignored">Invalid scheme</a>`;
  const request = async (url, options) => {
    assert.equal(url.origin, 'https://html.duckduckgo.com');
    assert.equal(url.searchParams.get('q'), 'PDF & OCR');
    assert.equal(options.redirect, 'error');
    return new Response(html);
  };
  const matches = await searchDuckDuckGo('PDF & OCR', request);
  assert.deepEqual(matches, [{ title: 'A & B', snippet: 'An example snippet.', url: target,
    citation: `[A &#38; B](<${target}>)` }]);
  const tool = { index: 1, kind: 'tool', result: JSON.stringify({ matches }) };
  assert.deepEqual([...bookBotWebCitationUrls([{ ...tool, name: 'search_web' }])], [target]);
  assert.equal(bookBotWebCitationUrls([{ ...tool, name: 'search_library_ocr' }]), undefined);
  assert.equal(await searchDuckDuckGo('PDF', async () => new Response('<form id="challenge-form"></form>', { status: 202 })), null);
  assert.deepEqual(await searchDuckDuckGo('PDF', async () => new Response('<div class="no-results"></div>')), []);
});

test('a quoted other-book title and parenthesized PDF page link to the returned source', () => {
  const url = '/viewer/AI/Other_Book.pdf?page=105';
  const citation = { filename: 'Other_Book.pdf', title: 'Other Book', page: 105, markdown: `[Other Book p. 105](${url})` };
  const sources = new Map([[url, citation]]);
  const normalize = text => normalizeBookBotOtherCitations(text, 'Current.pdf', sources);
  assert.equal(normalize('참고로 「Other Book」(p. 105, 같은 주제)도 있습니다.'),
    `참고로 「Other Book」([p. 105](${url}), 같은 주제)도 있습니다.`);
  assert.equal(normalize('Other_Book.pdf p. 105'), `[Other&#95;Book.pdf p. 105](${url})`);
  assert.equal(normalize('현재 책 [PDF p. 105]'), '현재 책 [PDF p. 105]');
  const ambiguous = new Map([...sources, ['/viewer/Other/Other_Book.pdf?page=105', citation]]);
  assert.equal(normalizeBookBotOtherCitations('「Other Book」(p. 105)', 'Current.pdf', ambiguous), '「Other Book」(p. 105)');
});

test('the model-facing schemas accept the same action variants the server dispatches', async () => {
  for (const { name, args, rejected, expected } of [
    { name: 'book_index', args: { action: 'import_ocr', text: 'Context 8, 9' },
      rejected: { action: 'import_ocr', text: 'Context 8', pdfPages: [2] },
      expected: { kind: 'index-import', entries: [{ term: 'Context', pages: [8, 9] }], firstPdfPage: undefined } },
    { name: 'edit_book_outline', args: { updates: [{ key: '1', title: 'Renamed' }] },
      rejected: { updates: [{ key: '1', title: 'Renamed' }], removeKeys: ['1'] },
      expected: { kind: 'outline', entries: [{ ...outline[0], title: 'Renamed' }] } },
    { name: 'book_comment', args: { action: 'create', page: 2, attachPageImage: true, imageRect: rect },
      rejected: { action: 'create', page: 2, images: [{ attachment: 1 }] },
      expected: { kind: 'comment', page: 2, body: '', attachPageImage: true, imageRect: rect } },
    { name: 'book_comment', args: { action: 'create', referencePages: [2], images: [{ attachment: 1 }] },
      rejected: { action: 'create', images: [{ page: 2, attachment: 1 }] },
      expected: { domain: 'book_comment', action: 'create', args: { referencePages: [2], images: [{ attachment: 1 }] } } },
    { name: 'book_clip', args: { action: 'create', page: 2, rect, comment: 'Keep this', fillColor: '#00ff00' },
      rejected: { action: 'create', page: 2, id: 'edbb4ebf-e0b4-467a-9371-8e829bd79916' },
      expected: { kind: 'clip', page: 2, rect, borderColor: '#f59e0b', comment: 'Keep this', fillColor: '#00ff00', fillOpacity: undefined } },
    { name: 'page_translation', args: { action: 'edit', page: 2, markdown: 'Revised' },
      rejected: { action: 'edit', page: 2, text: 'Revised' },
      expected: { domain: 'page_translation', action: 'edit', args: { page: 2, markdown: 'Revised' } } },
    { name: 'viewer', args: { action: 'navigate', page: 2 }, rejected: { action: 'navigate', zoom: 125 },
      expected: { domain: 'viewer', action: 'navigate', args: { page: 2 } } },
    { name: 'pdf_document', args: { action: 'edit', page: 2, operation: 'replace', attachment: 1 },
      rejected: { action: 'edit', page: 2, operation: 'replace' },
      expected: { domain: 'pdf_document', action: 'edit', args: { page: 2, operation: 'replace', attachment: 1 } } },
  ]) {
    const { tools, catalogue, dispatched } = setup();
    const schema = catalogue.get(name).parameters;
    assert.equal(matchesToolRule(schema, rejected), false, name);
    assert.equal((await tools.invoke(name, rejected)).error, 'invalid_arguments', name);
    assert.equal(matchesToolRule(schema, args), true, name);
    assert.equal((await tools.invoke(name, args)).status, 'queued_for_save', name);
    assert.deepEqual(dispatched, [expected], name);
  }
});
