import assert from 'node:assert/strict';
import { it } from 'node:test';
import { chapterEvidence } from '../dist/server/study-comic/chapterEvidence.js';
import { createComicSource } from '../dist/server/study-comic/source.js';
import { productionSource } from '../dist/server/study-comic/productionSource.js';

const chapter = { key: '0', title: 'Flow', first: 63, last: 82 };
const model = { baseUrl: 'http://example.test/v1', model: 'test' };

it('keeps the book overview outside the selected OCR evidence sent to ComicAI', () => {
  const section = { ...chapter, last: 63, sharedEnd: true, nextTitle: 'Density' };
  const source = productionSource(section, {
    outline: [
      { title: 'Models', page: 1, depth: 0 }, { title: 'Flow', page: 63, depth: 1 },
      { title: 'Density', page: 63, depth: 1 }, { title: 'Diffusion', page: 100, depth: 1 },
    ],
    preface: [{ title: 'Preface', pages: [{ page: 2, text: 'A guide to models.' }] }],
    pages: [{ page: 63, text: 'Earlier topic\nFlow\nTrack a particle.\nDensity\nAnother topic' }],
  }, 'Generative AI');
  assert.deepEqual(source.pages, [{ page: 63, text: 'Flow\nTrack a particle.' }]);
  for (const term of ['Generative AI', 'Models → Flow', 'Diffusion', 'A guide to models.']) {
    assert.ok(source.overview.includes(term));
  }
  assert.match(source.overview, /Book context from the table of contents and introductory OCR/);
  const withSummary = productionSource(chapter, { outline: [], preface: [], pages: source.pages },
    'Generative AI', 'The book compares several families of models.');
  assert.match(withSummary.overview, /Saved book summary: The book compares several families of models/);
  assert.deepEqual(withSummary.pages, source.pages);
  const readerSummary = productionSource(chapter, { outline: [], preface: [], pages: source.pages },
    'Generative AI', 'Readers compare energy, flow and diffusion.', 'reader');
  assert.match(readerSummary.overview, /Reader-provided book summary: Readers compare energy, flow and diffusion/);
  assert.deepEqual(readerSummary.pages, source.pages);
});

it('bounds oversized production OCR and retains evidence from the end of a long chapter', () => {
  const pages = Array.from({ length: 400 }, (_, i) => ({ page: i + 1, text: 'A'.repeat(500) + '🧪end' }));
  const source = productionSource({ ...chapter, first: 1, last: 400 }, { pages, preface: [], outline: [] });
  assert.equal(source.pages[0].page, 1);
  assert.equal(source.pages.at(-1).page, 400);
  assert.ok(source.pages.at(-1).text.endsWith('🧪end'));
  assert.ok(source.pages.reduce((sum, p) => sum + Array.from(p.text).length, 0) <= 100_000);
});

it('keeps only the selected heading when two sections share a physical OCR page', async () => {
  const selected = await chapterEvidence(assert.fail, model, { ...chapter, last: 63, nextTitle: 'Density', sharedEnd: true },
    'en', [{ page: 63, text: 'Introduction\nEarlier concept.\nFlow\nTrace a moving point.\nDensity\nLater concept.' }]);
  assert.equal(selected[0].text, 'Flow\nTrace a moving point.');
});

it('reads all pages of a long chapter and accepts a positively identified blank page', async () => {
  const entries = [{ ...chapter, depth: 0, page: 63 }, { key: '0.0', title: 'Movement', depth: 1, page: 63 },
    { key: '1', title: 'Next chapter', depth: 0, page: 83 }];
  const read = [];
  const source = createComicSource({ pdfPageCount: async () => 136, getCachedPage: async (_folder, _file, index) => {
    read.push(index + 1);
    return index === 81 ? { source: 'blank', text: '' } : { source: 'vision', text: 'Time and position.' };
  } }, { version: async () => 'snapshot', write: async (_b, _v, callback) => callback() }, async () => entries);
  const { pages, section } = await source.snapshot({ folder: 'test', filename: 'test.pdf', key: '0' });
  assert.equal(section.last, 82);
  assert.equal(pages.length, 19);
  assert.deepEqual(read, Array.from({ length: 21 }, (_, i) => i + 63));
});

it('considers the entire OCR before selecting original passages from long inputs', async () => {
  const pages = Array.from({ length: 30 }, (_, i) => ({ page: i + 1, text: ('Original printed page ' + (i + 1) + '. ').repeat(100) }));
  const seen = new Set();
  const select = async (_url, { body }) => {
    const { passages } = JSON.parse(JSON.parse(body).messages[1].content);
    for (const passage of passages) seen.add(passage.page);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ ids: [passages.length] }) }, finish_reason: 'stop' }] });
  };
  const result = await chapterEvidence(select, model, { ...chapter, first: 1, last: 30 }, 'en', pages);
  assert.equal(seen.size, 30);
  assert.equal(result.at(-1).page, 30);
  assert.ok(result.length < pages.length && result.every(({ page, text }) => pages[page - 1].text.includes(text)));
});
