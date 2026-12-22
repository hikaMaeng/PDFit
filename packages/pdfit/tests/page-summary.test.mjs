import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createOcrService } from '../dist/server/ocr/ocrService.js';
import { generateSummary, summaryMessages, summarySentences } from '../dist/server/page-speech/summary.js';
import { pageOcrModel } from '../dist/front/model/pageOcr.js';
import { pageSummaryModel } from '../dist/front/model/pageSummary.js';
import { pageSpeechModel } from '../dist/front/model/pageSpeech.js';
import { parseSummary } from '../dist/common/protocol/ocr/summary.js';
import { parsePageSpeechSentences } from '../dist/common/protocol/ocr/speech.js';
import { pageSummaryMessages } from '../dist/front/i18n/pageSummaryMessages.js';

const page = { folder: 'Fixtures', filename: 'Water.pdf', pageIndex: 1 };
const signal = new AbortController().signal;
const tick = () => new Promise(setImmediate);
function fixture(texts) {
  const records = texts.map((text, pageIndex) => text === null ? null : {
    pageIndex, pageCount: texts.length, source: text ? 'text-layer' : 'blank', text,
  });
  const open = () => createOcrService({
    catalogPath: () => '/water.pdf',
    catalog: {
      book: async () => ({ stamp: '1-1' }), pageCount: async () => texts.length,
      read: async (_, index) => structuredClone(records[index]),
      write: async (_, stamp, index, value) => { records[index] = structuredClone(value); },
    },
    submit: () => assert.fail('Summary must never run OCR'),
  });
  return { records, open };
}

test('only existing neighbors are required, blank neighbors count, the target needs text', async () => {
  const ocr = fixture([null, 'Middle.', null]).open();
  const source = await ocr.summarySource(page);
  assert.deepEqual(source.missing, [1, 3]);
  assert.deepEqual((await ocr.summarySource({ ...page, pageIndex: 0 })).missing, [1]);
  assert.deepEqual((await ocr.summarySource({ ...page, pageIndex: 2 })).missing, [3]);
  assert.deepEqual((await fixture(['', 'Middle.', '']).open().summarySource(page)).missing, []);
  assert.deepEqual((await fixture(['First.', '', 'Last.']).open().summarySource(page)).missing, [2]);
  const single = await fixture(['Only.']).open().summarySource({ ...page, pageIndex: 0 });
  assert.deepEqual(single.missing, []);
  assert.deepEqual(single.pages, [{ page: 1, position: 'current', text: 'Only.' }]);
  await assert.rejects(ocr.saveSummary(page, source.context, null, ['Test'], signal), { status: 409 });
});

test('summary revisions fence concurrent edits, generation after OCR changes and cache writes', async () => {
  const { open, records } = fixture(['Before.', 'Here.', 'After.']);
  const ocr = open();
  const { context } = await ocr.summarySource(page);
  const original = await ocr.getCachedPage(page.folder, page.filename, 1);
  const script = await ocr.savePageSpeechScript(page.folder, page.filename, 1, original.revision, null, ['Here.']);
  const first = await ocr.saveSummary(page, context, null, ['One.', 'Two.'], signal);
  assert.deepEqual((await open().summarySource(page)).summary.sentences, first.sentences);
  const read = await open().getCachedPage(page.folder, page.filename, 1);
  assert.equal(read.revision, original.revision);
  assert.equal('summary' in read, false);
  const second = await ocr.saveSummary(page, context, first.scriptRevision, ['One.', 'Three.'], signal);
  assert.equal(first.lineIds[0], second.lineIds[0]);
  assert.notEqual(first.lineIds[1], second.lineIds[1]);
  assert.equal(records[1].speech.scriptRevision, script.scriptRevision);
  await assert.rejects(ocr.saveSummary(page, context, first.scriptRevision, ['Old.'], signal), { status: 409 });
  records[2].text = 'Changed.';
  await assert.rejects(ocr.saveSummary(page, context, second.scriptRevision, ['Old.'], signal), { status: 409 });
  await ocr.savePageText(page.folder, page.filename, 1, original.revision, 'Edited.');
  const latest = await open().summarySource(page);
  assert.notEqual(latest.context, latest.summary.context);
  assert.deepEqual(latest.summary.sentences, second.sentences);
  await assert.rejects(ocr.saveSummary(page, latest.context, second.scriptRevision, ['Stale.'], AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(records[1].summary.scriptRevision, second.scriptRevision);
});

test('prompt separates full inputs and long answers use spoken sentences', async () => {
  const long = '가'.repeat(14000);
  const { pages } = await fixture([long, '여기.', '뒤.']).open().summarySource(page);
  const messages = summaryMessages(pages);
  assert.deepEqual(JSON.parse(messages[1].content).pages.map(p => [p.position, p.text]),
    [['previous', long], ['current', '여기.'], ['next', '뒤.']]);
  assert.match(messages[0].content, /analogies, metaphors/);
  const options = {
    resolveModel: async () => ({ baseUrl: 'http://fixture/v1', model: 'test' }),
    request: async (_, init) => {
      assert.deepEqual(JSON.parse(init.body).messages, messages);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ sentences: [long, '첫 문장. 다음 문장.'] }) } }] });
    },
  };
  const sentences = await generateSummary(pages, options, signal);
  assert.deepEqual(sentences, [long, '첫 문장.', '다음 문장.']);
  assert.equal(parsePageSpeechSentences(sentences), null);
  const summary = { context: 'a'.repeat(64), sentences, scriptRevision: randomUUID(), lineIds: sentences.map(() => randomUUID()) };
  assert.deepEqual(parseSummary(summary).sentences, sentences);
  assert.deepEqual(summarySentences('한 줄. 두 줄.\n\n세 줄.'), ['한 줄.', '두 줄.', '세 줄.']);
  assert.throws(() => summarySentences('  \n '));
});

test('switching tabs aborts script generation and summary playback without starting scans or lookahead', async t => {
  const context = 'c'.repeat(64);
  const summary = { context, scriptRevision: randomUUID(), sentences: ['Saved.'], lineIds: [randomUUID()] };
  const calls = [];
  t.after(pageOcrModel.close);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, ...init });
    if (url.endsWith('/script/status')) return Response.json({ sentences: null, scriptRevision: null });
    if (url.endsWith('/summary/status')) return Response.json({ context, summary, missing: [] });
    if (!init.body) return Response.json({
      text: 'Text.', source: 'text-layer', revision: context, pageIndex: 1, cached: true, durationMs: 1, pageCount: 3,
    });
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  });
  pageOcrModel.open(page.folder, page.filename, 2, 3);
  await tick();
  const manual = pageOcrModel.generateSpeechScript();
  pageOcrModel.readAloud();
  const request = calls.at(-1);
  assert.match(request.url, /\/script$/);
  pageOcrModel.selectTab('summary');
  await manual;
  await tick();
  assert.equal(request.signal.aborted, true);
  assert.equal(pageSpeechModel.state.status, 'idle');
  assert.equal(pageSummaryModel.playable, true);
  const start = calls.length;
  pageOcrModel.generateSpeechScript();
  pageOcrModel.scanPage();
  pageOcrModel.readAloud(() => assert.fail('no advance'));
  const playback = calls.at(-1);
  assert.match(playback.url, /\/summary\/audio$/);
  assert.equal(JSON.parse(playback.body).expectedScriptRevision, summary.scriptRevision);
  assert.equal(calls.length, start + 1);
  pageOcrModel.selectTab('ocr');
  await tick();
  assert.equal(playback.signal.aborted, true);
  assert.equal(pageSpeechModel.state.status, 'idle');
  assert.equal(pageSummaryModel.value, undefined);
});

test('summary translations cover all twelve locales and preserve missing page numbers', () => {
  for (const [key, values] of Object.entries(pageSummaryMessages)) {
    assert.equal(values.length, 12);
    assert.ok(values.every(text => text.trim()));
    if (key.includes('missing')) assert.ok(values.every(text => text.includes('{pages}')));
  }
});
