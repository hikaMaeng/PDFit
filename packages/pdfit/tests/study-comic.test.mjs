import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { once } from 'node:events';
import express from 'express';
import sharp from 'sharp';
import { comicFigureLabels, comicSection, parseComicPanelEdit, parseComicStoryboard, parseEducationCharacter } from '../dist/common/protocol/study-comic/index.js';
import { PDF_PAGE_REVISION_HEADER } from '../dist/common/protocol/pdf-page-edit/index.js';
import { StudyComicOutlineStatus } from '../dist/front/components/study-comic/outlineStatus.js';
import { StudyComicModel } from '../dist/front/components/study-comic/model.js';
import { studyComicQueue } from '../dist/front/components/study-comic/queue.js';
import { createComicSource, sameComicSource } from '../dist/server/study-comic/source.js';
import { OcrScanError } from '../dist/server/ocr/ocrScan.js';
import { PdfPageEditError } from '../dist/server/pdf-page-edit/editPdfPage.js';
import { LibraryOfflineError } from '../dist/server/services/libraryVolume.js';
import { sectionEvidence } from '../dist/server/study-comic/chapterEvidence.js';
import { productionSource } from '../dist/server/study-comic/productionSource.js';
import { createStudyEducationRouter } from '../dist/server/study-comic/educationRouter.js';
import { generateComicImage, generateComicStoryboard, requestComicJson } from '../dist/server/study-comic/generate.js';
import { prepareComicLettering } from '../dist/server/study-comic/balloons.js';
import { generateComicStage } from '../dist/server/study-comic/pipeline.js';
import { DEFAULT_EDUCATION_BACKGROUND, DEFAULT_EDUCATION_CHARACTERS } from '../dist/server/study-comic/personas.js';

const entries = [
  { key: '0', title: 'Chapter', page: 1, depth: 0 },
  { key: '0.0', title: 'Budget', page: 2, depth: 1 },
  { key: '1', title: 'Next chapter', page: 3, depth: 0 },
];
const section = comicSection(entries, 1, 10);
const book = { folder: 'test', filename: 'test.pdf', key: '0.0' };
const characters = [{ id: 'c1', name: 'Asuna', persona: 'Explains the lesson', appearance: 'white coat' }];
const panel = { scene: 'At a guild table', lesson: 'Opportunity cost', page: 2, cast: ['c1'],
  dialogue: [{ speaker: 'c1', text: 'One burger for four tickets.' }] };
const storyboard = { title: 'Budget', panels: [panel, panel, panel], characters, background: '' };

describe('study comic', () => {
  it('resolves a parent chapter, leaf section and headings that share a physical page', () => {
    assert.deepEqual(comicSection(entries, 0, 10), { key: '0', title: 'Chapter', first: 1, last: 2, nextTitle: 'Next chapter' });
    assert.deepEqual(section, { key: '0.0', title: 'Budget', first: 2, last: 2, nextTitle: 'Next chapter' });
    assert.equal(comicSection([{ ...entries[1], page: 3 }, entries[2]], 0, 10).last, 3);
    assert.equal(comicSection([{ ...entries[1], page: 4 }, entries[2]], 0, 10), null);
    assert.equal(comicSection([entries[1], { ...entries[2], page: null }], 0, 10), null);
  });

  it('clips numbered headings even when the outline only has their titles', () => {
    const source = [{ page: 78, text: [
      '5.3.4 Previous section', 'Outside selected topic.',
      '5.4', 'Example 2: binary classification', 'Learning text.',
      '5.5 Example 3: multiclass classification', 'Outside selected topic.',
    ].join('\n') }];
    const selected = { key: '6.3', first: 78, last: 78, sharedEnd: true,
      title: 'Example 2: binary classification', nextTitle: 'Example 3: multiclass classification' };
    assert.equal(sectionEvidence(selected, source)[0].text,
      '5.4\nExample 2: binary classification\nLearning text.');
    assert.equal(sectionEvidence({ ...selected, title: '5.6 Example 2: binary classification' }, source)[0].text,
      source[0].text.split('\n').slice(0, 5).join('\n'));
  });

  it('does not admit a selected section when OCR returned only its heading', () => {
    const scanned = { key: '0.3', title: '누가 이 모든 일을 하는가?', first: 30, last: 30 };
    const context = { pages: [{ page: 30, text: '누가 이 모든 일을 하는가' }], outline: [], preface: [] };
    assert.throws(() => productionSource(scanned, context),
      { code: 'ocr', missingPages: [30] });
    const withBody = [{ page: 30, text: '누가 이 모든 일을 하는가?\n\n비즈니스 분석가는 직책이 아닌 역할을 의미한다.' }];
    assert.deepEqual(productionSource(scanned, { ...context, pages: withBody }).pages, withBody);
  });

  it('requires readable source and refuses to commit after cached OCR changes', async () => {
    let saved;
    const ocr = { pdfPageCount: async () => 10, getCachedPage: async (_folder, _filename, page) => {
      return page === 1 ? saved : { text: 'Next chapter\nLater material.', revision: 'next' };
    }, readPdfPageText: async () => ({ text: '', textLayer: 'none' }) };
    const edits = { version: async () => 'rev1', write: async (_book, version, callback) => {
      if (version !== 'rev1') throw new PdfPageEditError('conflict');
      return callback();
    } };
    const source = createComicSource(ocr, edits, async () => entries);
    await assert.rejects(() => source.snapshot(book), { code: 'ocr' });
    saved = { text: 'Four tickets cost two dollars.', revision: 't1' };
    await assert.rejects(() => source.snapshot(book, 'old-revision'), { code: 'conflict' });
    const snapshot = await source.snapshot(book);
    assert.equal(snapshot.pages[0].page, 2);
    saved = { text: 'Changed source.', revision: 't2' };
    await assert.rejects(() => source.commit(book, snapshot, () => assert.fail('must not write')), { code: 'changed' });
  });

  it('keeps an unchanged comic current after the file revision changes', async () => {
    let fileRevision = '1'.repeat(64);
    let text = 'Budget\nFour tickets cost two dollars.';
    const source = createComicSource({
      pdfPageCount: async () => 10,
      getCachedPage: async (_folder, _filename, page) => ({ text: page === 1 ? text : 'Next chapter\nLater material.' }),
    }, {
      version: async () => fileRevision,
      write: async (_book, revision, work) => {
        if (revision !== fileRevision) throw new PdfPageEditError('conflict');
        return work();
      },
    }, async () => entries);
    const published = await source.snapshot(book);
    fileRevision = '2'.repeat(64);
    const remounted = await source.snapshot(book);
    assert.notEqual(remounted.hash, published.hash);
    assert.equal(sameComicSource(remounted.hash, published.hash), true);
    await assert.rejects(source.commit(book, published, () => assert.fail('must obtain a current write lock')), { code: 'conflict' });
    text = 'Budget\nFour tickets cost three dollars.';
    assert.equal(sameComicSource((await source.snapshot(book)).hash, published.hash), false);
    assert.equal(sameComicSource('legacy:' + published.hash.slice(-64), published.hash), false);
  });

  it('uses reliable PDF text for unsaved pages and identifies the exact missing pages', async () => {
    const outline = [
      { ...entries[0], page: 2 },
      { ...entries[2], page: 8 },
    ];
    const native = new Map([
      [2, { text: 'Reliable embedded text', textLayer: 'visible' }],
      [3, { text: 'Broken OCR layer', textLayer: 'hidden', untrusted: true }],
      [4, { text: '', textLayer: 'none', emptyPage: true }],
      [5, { text: '', textLayer: 'none' }],
      [7, { text: 'Next chapter\nNew material.', textLayer: 'visible' }],
    ]);
    const ocr = {
      pdfPageCount: async () => 10,
      getCachedPage: async (_folder, _filename, i) => i === 1 ? { text: 'Reader correction', edited: true, revision: 't1' }
        : i === 6 ? { text: '', source: 'blank' } : null,
      readPdfPageText: async (_folder, _filename, i) => native.get(i) ?? assert.fail('must use the saved page'),
    };
    const edits = { version: async () => 'rev', write: async (_book, _version, callback) => callback() };
    const source = createComicSource(ocr, edits, async () => outline);
    const chapter = { ...book, key: '0' };
    await assert.rejects(() => source.snapshot(chapter), { code: 'ocr', missingPages: [4, 6] });
    native.set(3, { text: 'Repaired text', textLayer: 'visible' });
    native.set(5, { text: 'Additional text', textLayer: 'visible' });
    const snapshot = await source.snapshot(chapter);
    assert.deepEqual(snapshot.pages, [
      { page: 2, text: 'Reader correction', revision: 't1' }, { page: 3, text: 'Reliable embedded text' },
      { page: 4, text: 'Repaired text' }, { page: 6, text: 'Additional text' },
    ]);
    await source.commit(chapter, snapshot, pages => assert.deepEqual(pages, snapshot.pages));
  });

  it('includes a section continuation before the next heading on the following PDF page', async () => {
    const outline = [
      { key: '0', depth: 0, page: 39, title: '기억의 메커니즘' },
      { key: '1', depth: 0, page: 40, title: '이징 모델에서 홉필드 네트워크로' },
    ];
    const selection = { ...book, key: '0' };
    const first = '기억의 메커니즘\n컴퓨터는 대량의 데이터를 정확하게 기억하는 점에 있어서는 사람';
    const tail = '보다 훨씬 우수하다고 할 수 있습니다.\n기억은 서로 연결되어 있습니다.';
    const heading = '이징 모델에서\n홉필드 네트워크로';
    let next;
    const source = createComicSource({
      pdfPageCount: async () => 42,
      getCachedPage: async (_f, _n, i) => i === 38 ? { text: first, revision: 'first' } : next,
      readPdfPageText: async () => ({ text: '', textLayer: 'none' }),
    }, { version: async () => 'rev', write: async (_b, _v, callback) => callback() }, async () => outline);

    await assert.rejects(source.snapshot(selection), { code: 'ocr', missingPages: [40] });
    next = { text: [tail, heading, 'Next section only.'].join('\n'), revision: 'second' };
    const snapshot = await source.snapshot(selection);
    assert.equal(snapshot.section.last, 40);
    assert.equal(snapshot.section.sharedEnd, true);
    assert.deepEqual(await source.section(selection), snapshot.section);
    const context = { pages: snapshot.pages, preface: [], outline };
    assert.deepEqual(productionSource(snapshot.section, context).pages, [
      { page: 39, text: first }, { page: 40, text: tail },
    ]);

    next = { text: [tail, heading, 'Edited next section only.'].join('\n'), revision: 'third' };
    await source.commit(selection, snapshot, pages => assert.deepEqual(pages, snapshot.pages));
    next = { text: [heading, 'Next section starts at the top.'].join('\n') };
    assert.equal((await source.snapshot(selection)).section.last, 39);
    next = { text: 'Readable material with no confirmed section boundary.' };
    assert.equal((await source.snapshot(selection)).section.last, 39);
  });

  it('reads one OCR revision in 32-page batches with the same snapshot hash, fallback and boundary', async () => {
    const outline = [
      { key: '0', depth: 0, page: 3, title: 'Main section' },
      { key: '1', depth: 0, page: 40, title: 'Next chapter' },
    ];
    const selected = { ...book, key: '0' };
    const edits = { version: async () => 'file-revision', write: async (_book, _version, read) => read() };
    const cached = index => {
      if (index === 4) return { source: 'blank', text: 'Ignored old OCR' };
      if (index === 32 || index === 33) return null;
      if (index === 39) return { text: 'Continuation.\nNext chapter\nExcluded text.', revision: 'next' };
      return { text: ` Page ${index + 1} `, revision: `ocr-${index}` };
    };
    const pdfReads = [];
    const ocr = {
      pdfPageCount: async () => 45,
      getCachedPage: async (_folder, _file, index) => cached(index),
      readPdfPageText: async (_folder, _file, index) => {
        pdfReads.push(index);
        if (index === 32) return { text: 'Native text', textLayer: 'visible' };
        assert.equal(index, 33);
        return { text: '', emptyPage: true };
      },
    };
    const legacy = await createComicSource(ocr, edits, async () => outline).snapshot(selected);
    pdfReads.length = 0;
    const batches = [];
    const batched = createComicSource({
      ...ocr,
      getCachedPage: async () => assert.fail('must use batch cache reads'),
      getCachedPages: async (_f, _n, indices, expected) => {
        batches.push({ indices, expected });
        return { sourceRevision: 'ocr-source', pages: indices.map(cached) };
      },
    }, edits, async () => outline);
    const snapshot = await batched.snapshot(selected);
    assert.deepEqual(snapshot, legacy);
    assert.deepEqual(snapshot.pages.at(-1), { page: 40, text: 'Continuation.' });
    assert.deepEqual(pdfReads, [32, 33]);
    assert.deepEqual(batches, [
      { indices: [], expected: undefined },
      { indices: Array.from({ length: 32 }, (_, i) => i + 2), expected: 'ocr-source' },
      { indices: [34, 35, 36, 37, 38, 39], expected: 'ocr-source' },
      { indices: [], expected: 'ocr-source' },
    ]);
  });

  it('pins preface OCR to the snapshot and preserves excerpt deduplication and the text budget', async () => {
    const outline = [
      { key: '0', title: 'Preface', page: 1, depth: 0 },
      { key: '1', title: 'Foreword', page: 1, depth: 0 },
      { key: '2', title: 'Chapter 1', page: 3, depth: 0 },
      { key: '3', title: 'Introduction', page: 4, depth: 0 },
      { key: '4', title: 'Prologue', page: 5, depth: 0 },
      { key: '5', title: 'Budget', page: 6, depth: 0 },
    ];
    const selected = { ...book, key: '5' };
    let revision = 'ocr-source';
    const batches = [];
    const cached = index => index === 0 ? { text: 'a'.repeat(6500) } : index === 1 ? { source: 'blank', text: '' }
      : index === 3 ? { text: 'b'.repeat(6000) } : index === 5 ? { text: 'Budget source' } : assert.fail('unneeded OCR');
    const ocr = {
      pdfPageCount: async () => 6,
      getCachedPage: async () => assert.fail('must use batch cache reads'),
      getCachedPages: async (_f, _n, indices, expected) => {
        batches.push({ indices, expected });
        if (expected !== undefined && expected !== revision) throw new OcrScanError('source-changed', 'PDF changed');
        return { sourceRevision: revision, pages: indices.map(cached) };
      },
    };
    const edits = { version: async () => 'file-revision', write: async (_book, _version, read) => read() };
    const source = createComicSource(ocr, edits, async () => outline);
    const snapshot = await source.snapshot(selected);
    batches.length = 0;
    const context = await source.context(selected, snapshot.pages);
    assert.deepEqual(batches, [
      { indices: [0, 1], expected: revision }, { indices: [1], expected: revision }, { indices: [3], expected: revision },
    ]);
    assert.deepEqual(context.preface, [
      { title: 'Preface', pages: [{ page: 1, text: 'a'.repeat(6500) }] },
      { title: 'Introduction', pages: [{ page: 4, text: 'b'.repeat(5500) }] },
    ]);
    assert.equal(context.pages, snapshot.pages);
    revision = 'replaced';
    await assert.rejects(source.context(selected, snapshot.pages), { code: 'changed' });
  });

  it('rejects a changed source after native fallback instead of committing mixed OCR', async () => {
    let revision = 'original';
    const ocr = {
      pdfPageCount: async () => 10,
      getCachedPages: async (_f, _n, indices, expected) => {
        if (expected !== undefined && expected !== revision) throw new OcrScanError('source-changed', 'PDF changed');
        return { sourceRevision: revision, pages: indices.map(index => index === 1 ? null : { text: 'Next chapter' }) };
      },
      readPdfPageText: async () => {
        revision = 'replaced';
        return { text: 'Native text', textLayer: 'visible' };
      },
    };
    const edits = { version: async () => 'file-revision', write: async (_book, _version, read) => read() };
    const source = createComicSource(ocr, edits, async () => entries);
    await assert.rejects(source.snapshot(book), { code: 'changed' });
  });

  it('logs only the phase and volume failure when source preparation is offline', async t => {
    const failure = new LibraryOfflineError('private path', 'busy');
    const warn = t.mock.method(console, 'warn', () => {});
    const source = createComicSource({
      getCachedPages: async () => { throw failure; },
    }, {}, async () => [{ key: '0', title: 'Preface', page: 1, depth: 0 }]);
    await assert.rejects(source.context(book, []), error => error === failure);
    assert.deepEqual(warn.mock.calls.map(call => call.arguments), [
      ['[study-comic source]', { phase: 'context', volumeFailure: 'busy' }],
    ]);
  });

  it('validates page and speaker instead of trusting generated or edited JSON', () => {
    assert.ok(parseComicStoryboard(storyboard, section, characters));
    assert.equal(parseComicStoryboard({ ...storyboard, panels: [panel, panel, { ...panel, page: 3 }] }, section, characters), null);
    assert.equal(parseComicStoryboard({ ...storyboard, panels: [panel, panel, { ...panel, cast: ['not-in-cast'] }] }, section, characters), null);
    assert.equal(parseEducationCharacter({ ...DEFAULT_EDUCATION_CHARACTERS[0], importance: 0.1 }), null);
    assert.equal(DEFAULT_EDUCATION_CHARACTERS[0].name, '아스나');
    assert.equal(DEFAULT_EDUCATION_CHARACTERS[1].name, '키리토');
  });

  it('accepts only scoped text patches for a production cut and linked source', () => {
    const edit = { dialogue: [{ line: 1, text: ' 73 plus 21 is 94. ' }],
      scenario: { scene: 5, dialogue: [{ line: 3, text: 'A total of 94.' }] },
      directions: [{ panel: 11, text: 'Compare 73 and 21.' }] };
    assert.deepEqual(parseComicPanelEdit(edit), { ...edit, dialogue: [{ line: 1, text: '73 plus 21 is 94.' }] });
    assert.equal(parseComicPanelEdit({ ...edit, dialogue: [{ ...edit.dialogue[0], speaker: 'c2' }] }), null);
    assert.equal(parseComicPanelEdit({ ...edit, scenario: { ...edit.scenario, scene: 0 } }), null);
    assert.equal(parseComicPanelEdit({ dialogue: [...edit.dialogue, ...edit.dialogue] }), null);
    assert.equal(parseComicPanelEdit({ directions: [{ panel: 11, text: '' }] }), null);
    assert.equal(parseComicPanelEdit({ directions: [{ panel: 11, text: 'x'.repeat(601) }] }), null);
    assert.ok(parseComicPanelEdit({ visuals: [{ item: 1, brief: 'x'.repeat(1600) }] }));
    assert.equal(parseComicPanelEdit({}), null);
  });

  it('loads the whole outline and the saved preface OCR beside the selected pages', async () => {
    const outline = [
      { key: '0', title: '이 책에 대해', page: 1, depth: 0 },
      { key: '1', title: 'Chapter', page: 3, depth: 0 },
      { key: '1.0', title: 'Budget', page: 3, depth: 1 },
      { key: '2', title: 'Next chapter', page: 4, depth: 0 },
    ];
    const reads = [];
    const ocr = { getCachedPage: async (_folder, _filename, page) => {
      reads.push(page);
      return page === 0 ? { text: 'Purpose of the book.' } : null;
    } };
    const selected = [{ page: 3, text: 'Only selected OCR.' }];
    const context = await createComicSource(ocr, {}, async () => outline).context(book, selected);
    assert.deepEqual(reads, [0, 1]);
    assert.equal(context.outline.length, 4);
    assert.deepEqual(context.pages, selected);
    assert.deepEqual(context.preface, [{ title: outline[0].title, pages: [{ page: 1, text: 'Purpose of the book.' }] }]);
  });

  it('sends the ordered cast, the world and only the selected source to the LLM', async () => {
    const settings = { background: DEFAULT_EDUCATION_BACKGROUND, characters: DEFAULT_EDUCATION_CHARACTERS.map((character) => ({
      ...character, id: 'ignored', photos: ['must-not-send'],
    })) };
    const request = async (_url, { body }) => {
      assert.match(JSON.parse(body).messages[0].content, /Keep the positions of the two characters and their shared point of contact/);
      assert.match(JSON.parse(body).messages[0].content, /"page":2/);
      assert.equal(JSON.parse(body).reasoning_effort, undefined);
      const context = JSON.parse(JSON.parse(body).messages[1].content);
      assert.equal(context.characters[0].name, '아스나');
      assert.equal(context.characters[1].name, '키리토');
      assert.equal(context.background, DEFAULT_EDUCATION_BACKGROUND);
      assert.deepEqual(context.pages, [{ page: 2, text: 'A burger costs two dollars.' }]);
      assert.ok(!body.includes('must-not-send'));
      return Response.json({ choices: [{ message: { content: JSON.stringify(storyboard) }, finish_reason: 'stop' }] });
    };
    const draft = await generateComicStoryboard(request, { baseUrl: 'http://example.test/v1', model: 'text' }, section,
      [{ page: 2, text: 'A burger costs two dollars.' }], 'ko', settings);
    assert.equal(draft.characters[0].name, '아스나');
  });

  it('uses physical PDF page numbers and keeps every scenario scene within that section', async () => {
    const selected = { ...section, first: 63, last: 64 };
    const saved = { summary: { pages: [{ page: 63, text: 'A burger costs two dollars.' }], value: {} },
      objectives: { items: [{ page: 63, goal: 'Predict the price of two burgers', misconception: 'Count only one', check: 'Price a pair' }] } };
    const settings = { background: '', characters: DEFAULT_EDUCATION_CHARACTERS };
    async function run(model, lastPage) {
      return generateComicStage(async (_url, { body }) => {
        const payload = JSON.parse(body);
        if (JSON.parse(payload.messages[1].content).assignment === 'critique') {
          return Response.json({ choices: [{ message: { content: '{"notes":[]}' }, finish_reason: 'stop' }] });
        }
        const instruction = payload.messages[0].content;
        assert.match(instruction, /physical PDF page number from 63 to 64/);
        assert.match(instruction, /"page":63/);
        assert.match(instruction, /1–6 short dialogue lines/);
        assert.equal(payload.reasoning_effort, 'none');
        for (const key of ['max_tokens', 'max_completion_tokens', 'max_output_tokens']) {
          assert.ok(!(key in payload));
        }
        const scene = { action: 'Compare the tickets.', page: 63, dialogue: panel.dialogue };
        const content = JSON.stringify({ scenes: [scene, { ...scene, page: lastPage }],
          evidence: [{ objective: 1, scene: 1, source: 1, line: 0 }] });
        return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
      }, { baseUrl: 'http://example.test/v1', model }, 'scenario', selected, 'ko', settings, saved);
    }
    assert.deepEqual((await run('qwen36-35b', 64)).scenes.map(({ page }) => page), [63, 64]);
    assert.deepEqual((await run('qwen4-35b', 64)).scenes.map(({ page }) => page), [63, 64]);
    await assert.rejects(() => run('qwen4-35b', 1), { code: 'script' });
  });

  it('repairs a seven-panel storyboard with one new completion', async () => {
    const prompts = [];
    const settings = { background: '', characters: DEFAULT_EDUCATION_CHARACTERS };
    const request = async (_url, { body }) => {
      prompts.push(JSON.parse(body).messages[0].content);
      const content = JSON.stringify({ ...storyboard, panels: Array(prompts.length === 1 ? 7 : 6).fill(panel) });
      return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
    };
    const result = await generateComicStoryboard(request, { baseUrl: 'http://example.test/v1', model: 'qwen4-35b' },
      section, [{ page: 2, text: 'A burger costs two dollars.' }], 'ko', settings);
    assert.equal(result.panels.length, 6);
    assert.equal(prompts.length, 2);
    assert.match(prompts[0], /panels array has 3 to 6 entries/);
    assert.match(prompts[1], /previous response failed validation/);
  });

  it('retries malformed comic JSON once and surfaces a transport error without retrying it', async () => {
    const model = { baseUrl: 'http://example.test/v1', model: 'text' };
    let attempts = 0;
    const request = async () => {
      attempts++;
      return Response.json({ choices: [{ message: { content: attempts === 1 ? '{' : '{"items":[]}' }, finish_reason: 'stop' }] });
    };
    assert.deepEqual(await requestComicJson(request, model, 'Return the plan.', {}, value => value), { items: [] });
    assert.equal(attempts, 2);

    attempts = 0;
    const unavailable = async () => {
      attempts++;
      return new Response(null, { status: 503 });
    };
    await assert.rejects(requestComicJson(unavailable, model, 'Return the plan.', {}, value => value), { code: 'script' });
    assert.equal(attempts, 1);
  });

  it('accepts separate profile photo uploads and rejects unsupported bytes in an isolated router', async () => {
    const profile = '51ba2340-9cf2-420a-bb1c-7ee8ccafc001';
    const saved = new Map();
    const app = express();
    app.use(express.json());
    app.use(createStudyEducationRouter({
      addPhoto: async (character, bytes) => {
        assert.equal(character, profile);
        const id = `51ba2340-9cf2-420a-bb1c-7ee8ccafc00${2 + saved.size}`;
        saved.set(id, bytes);
        return id;
      },
      photo: async (character, id) => character === profile ? saved.get(id) : null,
    }));
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const path = `http://127.0.0.1:${server.address().port}/characters/${profile}/photos`;
      const opts = { method: 'POST', headers: { 'Content-Type': 'image/png' } };
      const bad = await fetch(path, { ...opts, body: 'invalid' });
      assert.equal(bad.status, 415);
      await bad.body?.cancel();
      for (const background of ['green', 'blue']) {
        const png = await sharp({ create: { width: 8, height: 8, channels: 3, background } }).png().toBuffer();
        const uploaded = await fetch(path, { ...opts, body: png });
        assert.equal(uploaded.status, 201);
        const { id } = await uploaded.json();
        const recovered = await fetch(`${path}/${id}`);
        assert.equal(recovered.headers.get('content-type'), 'image/png');
        const bytes = Buffer.from(await recovered.arrayBuffer());
        assert.equal((await sharp(bytes).metadata()).width, 8);
      }
      assert.equal(saved.size, 2);
    } finally {
      server.close();
      await once(server, 'close');
    }
  });

  it('sends the ApiBond alias in the body, uses matching appearance and decodes bytes', async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'white' } }).png().toBuffer();
    const request = async (url, options) => {
      assert.equal(url, 'http://example.test/v1/images/generations');
      const payload = JSON.parse(options.body);
      assert.equal(payload.model, 'unsloth-noobai-xl');
      assert.equal(payload.steps, 24);
      assert.equal(payload.response_format, 'b64_json');
      assert.match(payload.prompt, /Asuna: white coat/);
      assert.match(payload.prompt, /^One illustrated comic panel\. Asuna points/);
      assert.match(payload.prompt, /No lettering, speech balloons/);
      assert.match(payload.negative_prompt, /speech balloons/);
      assert.doesNotMatch(payload.prompt, /webcomic|에너지|Dialogue space|One burger|Exact label/);
      assert.equal(options.headers.has('X-Apibond-Model'), false);
      return Response.json({ data: [{ b64_json: png.toString('base64') }] });
    };
    const legacy = { ...panel, scene: "Asuna points at a diagram labeled '에너지'. Dialogue space is the lower strip." };
    assert.deepEqual(comicFigureLabels(legacy), ['에너지']);
    assert.deepEqual(comicFigureLabels({ ...legacy, figureLabels: [] }), []);
    const result = await generateComicImage(request, { baseUrl: 'http://example.test/v1', model: 'unsloth-noobai-xl',
      apibond: true, headers: { 'X-Apibond-Model': 'unrelated' } }, { ...legacy, figureLabels: ['Exact label'] }, storyboard, 'fixture');
    assert.equal((await sharp(result).metadata()).format, 'png');
  });

  it('maps vision coordinates by dialogue slot and clears marks only inside the returned boxes', async () => {
    const image = await sharp(Buffer.from(`<svg width="512" height="512" xmlns="http://www.w3.org/2000/svg">
      <rect width="512" height="512" fill="#455b70"/>
      <g fill="white" stroke="#16191f" stroke-width="4">
        <ellipse cx="148" cy="128" rx="89" ry="54"/>
        <ellipse cx="361" cy="104" rx="91" ry="53"/>
      </g>
      <path d="M90 120h110v8H90z M306 106h110v8H306z" fill="#16191f"/>
      <circle cx="249" cy="352" r="31" fill="white"/>
    </svg>`)).png().toBuffer();
    const endpoint = { baseUrl: 'http://example.test/v1', model: 'vision' };
    const panel = { dialogue: [{ speaker: 'c1', text: 'Exact first line' }, { speaker: 'narrator', text: 'Exact second line' }] };
    const locations = [
      { line: 2, box: [165, 210, 405, 280], clearInk: true },
      { line: 1, box: [590, 185, 820, 245], clearInk: true },
    ];
    const request = async (url, init) => {
      assert.match(String(url), /chat\/completions$/);
      const payload = JSON.parse(init.body);
      assert.equal(payload.model, 'vision');
      assert.equal(payload.messages[1].content[1].type, 'image_url');
      assert.match(payload.messages[1].content[1].image_url.url, /^data:image\/png;base64,/);
      assert.equal(JSON.parse(payload.messages[1].content[0].text)[0].speaker, 'Guide');
      assert.doesNotMatch(init.body, /Exact first line/);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ balloons: locations }) }, finish_reason: 'stop' }] });
    };
    const detect = () => prepareComicLettering(request, endpoint, image, panel, [{ id: 'c1', name: 'Guide' }], new AbortController().signal);
    const result = await detect();
    assert.equal(result.balloons[0].x, 0.59);
    assert.equal(result.balloons[1].x, 0.165);
    const pixel = (x, y) => sharp(result.image).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer();
    assert.deepEqual([...(await pixel(130, 122))].slice(0, 3), [255, 255, 255]);
    assert.deepEqual([...(await pixel(82, 352))].slice(0, 3), [69, 91, 112]);
    locations[0].box = locations[1].box;
    await assert.rejects(detect(), { code: 'balloonVision' });
    locations[0].box = null;
    locations[0].clearInk = false;
    await assert.rejects(detect(), { code: 'balloons' });
  });

  it('updates a deleted outline icon and ignores a poll that started before the deletion', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let deliverPoll;
    const pendingPoll = new Promise((resolve) => { deliverPoll = resolve; });
    const data = { published: [book.key, '2'], existing: [book.key, '2'], comicAiConfigured: false, hasPreparedEpisodes: false };
    let calls = 0;
    const fetch = t.mock.method(globalThis, 'fetch', async (_url, options) => {
      assert.equal(options.cache, 'no-store');
      if (++calls === 1) return Response.json(data);
      return pendingPoll;
    });
    const outline = new StudyComicOutlineStatus();
    const query = new URLSearchParams({ folder: book.folder, filename: book.filename }).toString();
    const stop = outline.watch(book);
    const settle = () => new Promise(setImmediate);
    try {
      await settle();
      assert.equal(outline.state(query, book.key), 'published');
      assert.deepEqual(outline.creationBlockers(query, book.key), []);
      t.mock.timers.tick(4000);
      assert.equal(fetch.mock.callCount(), 2);
      outline.removed(book);
      assert.equal(outline.state(query, book.key), 'unpublished');
      assert.deepEqual(outline.creationBlockers(query, book.key), ['comicai', 'noPreparedEpisodes']);
      deliverPoll(Response.json(data));
      await settle();
      assert.equal(outline.state(query, book.key), 'unpublished');
      assert.equal(outline.state(query, '2'), 'published');
    } finally { stop(); }
  });

  it('refreshes generation blockers independently and keeps existing chapters accessible', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const data = { published: [], existing: ['2'], comicAiConfigured: false, hasPreparedEpisodes: true };
    t.mock.method(globalThis, 'fetch', async () => Response.json(data));
    const outline = new StudyComicOutlineStatus();
    const query = new URLSearchParams({ folder: book.folder, filename: book.filename }).toString();
    const stop = outline.watch(book);
    const settle = () => new Promise(setImmediate);
    try {
      assert.deepEqual(outline.creationBlockers(query, book.key), ['loading']);
      await settle();
      assert.deepEqual(outline.creationBlockers(query, book.key), ['comicai']);
      assert.deepEqual(outline.creationBlockers(query, '2'), []);
      data.comicAiConfigured = true;
      data.hasPreparedEpisodes = false;
      t.mock.timers.tick(4000);
      await settle();
      assert.deepEqual(outline.creationBlockers(query, book.key), ['noPreparedEpisodes']);
      data.hasPreparedEpisodes = true;
      t.mock.timers.tick(4000);
      await settle();
      assert.deepEqual(outline.creationBlockers(query, book.key), []);
    } finally { stop(); }
  });

  it('looks up a chapter before opening set selection and submits exactly the selected set once', async (t) => {
    let returnSaved;
    let returnAdmission;
    const lookup = new Promise((resolve) => { returnSaved = resolve; });
    const admission = new Promise((resolve) => { returnAdmission = resolve; });
    const remote = { id: 'fixture-job', kind: 'production', phase: 'script' };
    const request = t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url.includes('/saved?')) return lookup;
      if (url.endsWith('/library/sets')) return Response.json({ comicAiConfigured: true, sets: [
        { id: 'a', name: 'Lab', episodeCount: 1 }, { id: 'b', name: 'River', episodeCount: 2 }, { id: 'c', name: 'Empty', episodeCount: 0 },
      ] });
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { mode: 'initial', setId: 'b', language: 'ko', revision: null });
      return admission;
    });
    const model = new StudyComicModel();
    const review = t.mock.method(studyComicQueue, 'review', () => assert.equal(model.open, false));
    const settle = () => new Promise(setImmediate);
    try {
      model.show(book, section, 'ko');
      assert.equal(model.open, false);
      model.show(book, section, 'ko');
      assert.equal(request.mock.callCount(), 1);
      returnSaved(Response.json({ record: null, progress: null, error: null }));
      await settle();
      assert.equal(request.mock.callCount(), 2);
      assert.equal(model.open, true);
      assert.equal(model.picker.selected, '');
      model.selectSet('c');
      assert.equal(model.canCreateProduction, false);
      model.selectSet('b');
      const first = model.createProduction();
      await model.createProduction();
      returnAdmission(Response.json(remote, { status: 202 }));
      await first;
      assert.equal(request.mock.calls.filter(({ arguments: [, opts] }) => opts?.method === 'POST').length, 1);
      assert.equal(request.mock.callCount(), 3);
      assert.deepEqual(review.mock.calls.map(call => call.arguments[0]), [remote]);
      assert.equal(model.picker, null);
      assert.equal(model.open, false);
    } finally { model.close(); }
  });

  it('opens the queue for an existing production job in progress and the reader after completion', async (t) => {
    const job = { id: 'tracked-production', kind: 'production', phase: 'script' };
    const record = { revision: 'previous-edition', draft: storyboard, published: storyboard };
    let progress = { stage: 'script' };
    const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(options?.method, undefined);
      if (url.includes('/saved?')) return Response.json({ record, progress, job });
      if (url.includes('/freshness?')) return Response.json({ stale: false });
      throw Error('Unexpected comic request');
    });
    const model = new StudyComicModel();
    const review = t.mock.method(studyComicQueue, 'review', () => assert.equal(model.open, false));
    try {
      model.show(book, section, 'ko');
      await new Promise(setImmediate);
      assert.deepEqual(review.mock.calls.map(call => call.arguments[0]), [job]);
      assert.equal(fetch.mock.callCount(), 1);
      progress = null;
      job.phase = 'done';
      model.show(book, section, 'ko');
      await new Promise(setImmediate);
      assert.equal(review.mock.callCount(), 1);
      assert.equal(model.open, true);
      assert.equal(model.status.record.published.title, storyboard.title);
    } finally { model.close(); }
  });

  it('uses the reader input, matching saved book summary, then the server fallback, without exposing the metadata id', async (t) => {
    const requests = [];
    const metadata = new Map();
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      assert.doesNotMatch(url, /driveFileId|summary-test/);
      if (url.includes('/saved?')) return Response.json({ record: null, progress: null });
      if (url.endsWith('/library/sets')) return Response.json({ comicAiConfigured: true, sets: [{ id: 'set', name: 'Set', episodeCount: 1 }] });
      assert.equal(init.method, 'POST');
      requests.push(JSON.parse(init.body));
      return Response.json({ code: 'ocr' }, { status: 409 });
    });
    const model = new StudyComicModel(async id => {
      assert.ok(metadata.has(id));
      return metadata.get(id);
    });
    const open = async (id) => {
      model.show(id ? { ...book, driveFileId: id } : book, section, 'ko');
      await new Promise(setImmediate);
    };
    try {
      await open();
      model.setBookSummary('  독자가 입력한 책 개요  ');
      await model.createProduction();
      assert.equal(requests.at(-1).summaryOrigin, 'reader');
      assert.equal(requests.at(-1).bookSummary, '독자가 입력한 책 개요');
      let deliver;
      const id = 'summary-test-current';
      metadata.set(id, new Promise(resolve => { deliver = resolve; }));
      await open(id);
      assert.equal(model.canCreateProduction, false);
      await model.createProduction();
      assert.equal(requests.length, 1);
      model.setBookSummary('직접 작성 중');
      deliver({ driveFileId: id, summary: '서재의 책 요약' });
      await new Promise(setImmediate);
      assert.equal(model.picker.summary, '직접 작성 중');
      await model.createProduction();
      assert.equal(requests.at(-1).bookSummary, '직접 작성 중');
      assert.equal(requests.at(-1).summaryOrigin, 'reader');
      model.setBookSummary('  ');
      await model.createProduction();
      assert.equal(requests.at(-1).bookSummary, '서재의 책 요약');
      assert.equal(requests.at(-1).summaryOrigin, 'metadata');
      await open(id);
      assert.equal(model.picker.summary, '서재의 책 요약');
      await model.createProduction();
      assert.equal(requests.at(-1).summaryOrigin, 'metadata');
      metadata.set('summary-test-wrong', { driveFileId: 'other', summary: '다른 책' });
      metadata.set('summary-test-missing', null);
      metadata.set('summary-test-inaccessible', { then: (_, reject) => reject(new Error('403')) });
      for (const other of ['summary-test-wrong', 'summary-test-missing', 'summary-test-inaccessible']) {
        await open(other);
        await model.createProduction();
        assert.equal(requests.at(-1).bookSummary, undefined);
        assert.equal(requests.at(-1).summaryOrigin, undefined);
      }
      const stale = 'summary-test-stale';
      metadata.set(stale, new Promise(resolve => { deliver = resolve; }));
      await open(stale);
      model.closePicker();
      await open();
      deliver({ driveFileId: stale, summary: '이전 책' });
      await new Promise(setImmediate);
      assert.equal(model.picker.summary, '');
      await model.createProduction();
      assert.equal(requests.at(-1).bookSummary, undefined);
    } finally { model.close(); }
  });

  it('opens a stored comic without contacting ComicAI and keeps the chosen set when OCR is missing', async (t) => {
    let record = { revision: 'saved-comic', draft: storyboard, published: storyboard };
    const request = t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url.includes('/saved?')) return Response.json({ record, progress: null, error: null });
      if (url.includes('/freshness?')) return Response.json({ stale: false });
      if (url.endsWith('/library/sets')) return Response.json({ comicAiConfigured: true, sets: [{ id: 'lab', name: 'Lab', episodeCount: 1 }] });
      assert.equal(options.method, 'POST');
      if (url === '/api/ocr/page') return Response.json({ error: 'OCR unavailable' }, { status: 502 });
      return Response.json({ code: 'ocr', missingPages: [2, 3, '2', 2] }, { status: 409 });
    });
    const model = new StudyComicModel();
    const settle = () => new Promise(setImmediate);
    try {
      model.show(book, section, 'ko');
      assert.equal(model.open, false);
      await settle();
      assert.equal(model.status.record.published.title, storyboard.title);
      assert.equal(model.open, true);
      assert.equal(request.mock.calls.some(({ arguments: [, options] }) => options?.method === 'POST'), false);
      record = null;
      model.show(book, section, 'ko');
      await settle();
      await model.createProduction();
      assert.equal(model.open, true);
      assert.equal(model.error, 'ocr');
      assert.deepEqual(model.missingSourcePages, [2]);
      assert.equal(model.picker.selected, 'lab');
      assert.equal(request.mock.calls.filter(({ arguments: [url] }) => url === '/api/ocr/page').length, 1);
    } finally { model.close(); }
  });

  it('reads only the missing pages and resubmits the selected production once', async (t) => {
    const calls = [];
    const production = { id: 'prepared-job', kind: 'production' };
    const queued = t.mock.method(studyComicQueue, 'review', () => {});
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url.includes('/saved?')) return Response.json({ record: null, progress: null, error: null });
      if (url.endsWith('/library/sets')) return Response.json({ comicAiConfigured: true, sets: [{ id: 'lab', name: 'Lab', episodeCount: 1 }] });
      const body = JSON.parse(options.body);
      calls.push({ url, body });
      assert.equal(new Headers(options.headers).get(PDF_PAGE_REVISION_HEADER), 'book-revision');
      if (url === '/api/ocr/page') {
        return Response.json({ text: 'Chosen chapter', source: 'vision', cached: false, pageIndex: body.pageIndex, pageCount: 6, durationMs: 4 });
      }
      return calls.length === 1
        ? Response.json({ code: 'ocr', missingPages: [4, 2, 4, 5] }, { status: 409 })
        : Response.json(production, { status: 202 });
    });
    const model = new StudyComicModel();
    try {
      model.show({ ...book, sourceRevision: 'book-revision' }, { ...section, last: 4 }, 'ko');
      await new Promise(setImmediate);
      model.setBookSummary('독자가 선택한 개요');
      await model.createProduction();
      assert.equal(calls.length, 4);
      assert.deepEqual(calls.slice(1, 3).map(({ body }) => body.pageIndex), [1, 3]);
      assert.deepEqual(calls[3], calls[0]);
      assert.equal(calls[3].body.setId, 'lab');
      assert.equal(calls[3].body.bookSummary, '독자가 선택한 개요');
      assert.equal(queued.mock.callCount(), 1);
      assert.equal(model.readingSourcePage, null);
      assert.equal(model.open, false);
    } finally { model.close(); }
  });

  it('stops preparing a previously selected section when its comic dialog closes', async (t) => {
    let notifyReading;
    const reading = new Promise(resolve => { notifyReading = resolve; });
    const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url.includes('/saved?')) return Response.json({ record: null, progress: null, error: null });
      if (url.endsWith('/library/sets')) return Response.json({ comicAiConfigured: true, sets: [{ id: 'lab', name: 'Lab', episodeCount: 1 }] });
      if (url !== '/api/ocr/page') return Response.json({ code: 'ocr', missingPages: [2, 3] }, { status: 409 });
      notifyReading();
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
    });
    const model = new StudyComicModel();
    try {
      model.show(book, { ...section, last: 3 }, 'ko');
      await new Promise(setImmediate);
      const creation = model.createProduction();
      await reading;
      assert.equal(model.readingSourcePage, 2);
      model.close();
      await creation;
      assert.equal(fetch.mock.calls.filter(({ arguments: [, options] }) => options?.method === 'POST').length, 2);
      assert.equal(model.error, null);
    } finally { model.close(); }
  });

  it('resumes an empty failed job directly and opens recovery when a stage result was saved', async (t) => {
    const job = { id: 'existing-job', phase: 'failed', resumable: true, hasCheckpoints: false };
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url.includes('/saved?')) return Response.json({ record: null, progress: null, error: 'config', job });
      assert.equal(options.method, 'POST');
      assert.equal(JSON.parse(options.body).mode, 'resume');
      return Response.json(job, { status: 202 });
    });
    const model = new StudyComicModel();
    const queue = t.mock.method(studyComicQueue, 'admit', () => assert.equal(model.open, false));
    try {
      model.show(book, section, 'ko');
      await new Promise(setImmediate);
      assert.equal(queue.mock.callCount(), 1);
      assert.equal(model.open, false);
      job.hasCheckpoints = true;
      model.show(book, section, 'ko');
      await new Promise(setImmediate);
      assert.equal(queue.mock.callCount(), 1);
      assert.equal(model.open, true);
    } finally { model.close(); }
  });

  it('ignores a delayed set lookup after switching chapters and redraws the selected panel of the current publication', async (t) => {
    let finishSets;
    const sets = new Promise(resolve => { finishSets = resolve; });
    const record = { revision: 'published-r1', imageRevision: 'published-r1', draft: storyboard,
      published: { ...storyboard, assembledPages: [{ page: 1, layoutId: 'r', width: 900, height: 1300 }] } };
    const job = { id: 'completed', kind: 'production', phase: 'done' };
    const sent = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url.endsWith('/sets')) return sets;
      if (url.includes('/saved?')) return Response.json(url.includes('key=second') ?
        { record, job, progress: null } : { record: null, progress: null });
      if (url.includes('/freshness?')) return Response.json({ stale: false });
      if (url.includes('/pipeline/rework?')) {
        sent.push(JSON.parse(init.body));
        return Response.json({ code: 'changed' }, { status: 409 });
      }
      throw Error('Unexpected call');
    });
    const model = new StudyComicModel();
    try {
      model.show(book, section, 'ko');
      await new Promise(setImmediate);
      assert.equal(model.picker.loading, true);
      model.show(book, { ...section, key: 'second' }, 'ko');
      await new Promise(setImmediate);
      finishSets(Response.json({ sets: [{ id: 'old', name: 'Old' }] }));
      await new Promise(setImmediate);
      assert.equal(model.picker, null);
      assert.match(model.assembledPage(1, record.imageRevision), /\/page\/1\?.*key=second.*revision=published-r1/);
      model.selectRedraw(2);
      await model.redrawPanel();
      assert.deepEqual(sent, [{ from: job.id, stage: 'image', page: 2, revision: record.revision }]);
      assert.equal(model.error, 'changed');
      assert.equal(model.status.record.published.title, record.published.title);
    } finally { model.close(); }
  });
});
