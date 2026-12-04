import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesToolRule } from '../dist/common/protocol/book-bot/toolSchema.js';
import { viewerOperations } from '../dist/common/protocol/book-bot/operation.js';
import { BOOK_TOOLS } from '../dist/server/book-bot/agent.js';
import { createBookBotLibraryTools } from '../dist/server/book-bot/libraryTools.js';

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
  const catalogue = new Map(JSON.parse(JSON.stringify([...tools.tools, ...BOOK_TOOLS])).map(({ function: fn }) => [fn.name, fn]));
  return { tools, catalogue, dispatched };
}

test('the full Bot tool catalogue publishes every enabled action, including each operation description', async () => {
  const { catalogue, tools, dispatched } = setup();
  assert.equal(catalogue.size, 19);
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
