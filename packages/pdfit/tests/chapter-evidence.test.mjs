import assert from 'node:assert/strict';
import { it } from 'node:test';
import { chapterEvidence } from '@comicai/core/chapterEvidence';
import { comicJsonModel } from '../dist/server/study-comic/generate.js';
import { createComicSource } from '../dist/server/study-comic/source.js';

const chapter = { key: '0', title: 'Flow', first: 63, last: 82 };
const model = { baseUrl: 'http://example.test/v1', model: 'test' };

it('keeps only the selected heading when two sections share a physical OCR page', async () => {
  const selected = await chapterEvidence(comicJsonModel(assert.fail, model), { ...chapter, last: 63, nextTitle: 'Density', sharedEnd: true },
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
  assert.deepEqual(read, Array.from({ length: 20 }, (_, i) => i + 63));
});

it('considers the entire OCR before selecting original passages from long inputs', async () => {
  const pages = Array.from({ length: 30 }, (_, i) => ({ page: i + 1, text: ('Original printed page ' + (i + 1) + '. ').repeat(100) }));
  const seen = new Set();
  const select = async (_url, { body }) => {
    const { passages } = JSON.parse(JSON.parse(body).messages[1].content);
    for (const passage of passages) seen.add(passage.page);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ ids: [passages.length] }) }, finish_reason: 'stop' }] });
  };
  const result = await chapterEvidence(comicJsonModel(select, model), { ...chapter, first: 1, last: 30 }, 'en', pages);
  assert.equal(seen.size, 30);
  assert.equal(result.at(-1).page, 30);
  assert.ok(result.length < pages.length && result.every(({ page, text }) => pages[page - 1].text.includes(text)));
});
