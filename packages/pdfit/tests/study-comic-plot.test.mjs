import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseComicStoryboard } from '../dist/common/protocol/study-comic/index.js';
import { parseComicPlot, plotCoordinates, plotEvidenceMatches, plotsNeedEvidence } from '../dist/common/protocol/study-comic/plot.js';
import { comicPagePlots, parseComicAssembledPages, publicationReview } from '../dist/common/protocol/study-comic/production.js';

const quote = '같은 시각 앞뒤의 위치를 비교한다.';
const plot = { basis: 'example', quote, title: '두 경로', caption: '두 번째 경로에 점프가 있다.',
  xLabel: '경과 시간', yLabel: '위치', series: [
    { name: '연속', segments: [[[0, 1], [1, 2], [2, 3]]] },
    { name: '워프', segments: [[[0, 1], [1, 2]], [[1, 5], [2, 6]]] },
  ] };
const panel = { scene: 'A water channel', lesson: 'Check the gap', page: 64, cast: [], dialogue: [] };
const section = { key: 'flow', title: 'Flow', first: 63, last: 64 };

test('keeps jumps in separate strokes and uses one scale for both paths', () => {
  const geometry = plotCoordinates(parseComicPlot(plot));
  const [first, jump] = geometry.series;
  const before = jump.segments[0].points.at(-1), after = jump.segments[1].points[0];
  assert.equal(jump.segments.length, 2);
  assert.equal(first.segments[0].points[1].y, before.y);
  assert.equal(before.x, after.x);
  assert.ok(before.y > after.y);
  assert.equal(before.open, true);
  assert.equal(after.open, false);
});

test('rejects unsupported data instead of dropping it or drawing a vertical line', () => {
  for (const segments of [[[[0, 0], [0, 1]]], [[[0, 0], [2, 1]], [[1, 4], [3, 6]]],
    [[[0, 0], [1, Infinity]]], [[[0, '1'], [2, 2]]], [[[1, 1]]]]) {
    const bad = { ...plot, series: [plot.series[0], { ...plot.series[1], segments }] };
    assert.equal(parseComicPlot(bad), null);
    assert.equal(parseComicStoryboard({ title: 'Flow', panels: [{ ...panel, plot: bad }] }, section, [], true), null);
  }
  assert.ok(parseComicStoryboard({ title: 'Flow', panels: [panel] }, section, [], true));
  assert.deepEqual(parseComicStoryboard({ title: 'Flow', panels: [{ ...panel, plot }] }, section, [], true).panels[0].plot, plot);
});

test('requires the same page and distinguishes invented coordinates from source pairs', () => {
  const plotted = { page: 64, plot };
  assert.equal(plotEvidenceMatches([plotted], [{ page: 64, text: quote.replace('시각 ', '시각\n') }]), true);
  assert.equal(plotEvidenceMatches([plotted], [{ page: 63, text: quote }]), false);
  const source = { ...plot, basis: 'source', quote: '측정점 (0, 1) (1, 2) (2, 3) (1, 5) (2, 6)' };
  assert.equal(plotEvidenceMatches([{ page: 64, plot: source }], [{ page: 64, text: source.quote }]), true);
  const wrong = { ...source, quote: '측정점 (0, 1) (1, 2) (2, 3) (1, 5) (6, 2)' };
  assert.equal(plotEvidenceMatches([{ page: 64, plot: wrong }], [{ page: 64, text: wrong.quote }]), false);
  assert.deepEqual(plotsNeedEvidence([plotted], [plotted]), []);
  assert.equal(plotsNeedEvidence([{ ...plotted, page: 63 }], [plotted]).length, 1);
});

test('selects plots by published page while keeping their physical source page', () => {
  const basePage = { layoutId: 'layout', width: 880, height: 1240 };
  const panels = [panel, { ...panel, plot }, panel];
  const pages = parseComicAssembledPages({ pages: [
    { ...basePage, page: 1, panelNumbers: [1] },
    { ...basePage, page: 2, panelNumbers: [2] },
    { ...basePage, page: 3, panelNumbers: [3] },
  ] }, panels.length);
  const expected = [{ number: 2, sourcePage: 64, plot }];
  assert.deepEqual(pages.map(page => comicPagePlots(page, panels)), [[], expected, []]);
  const [legacy] = parseComicAssembledPages({ pages: [{ ...basePage, page: 1 }] }, panels.length);
  assert.deepEqual(comicPagePlots(legacy, panels), expected);
});

test('new editions need spoken proof from every review window and a matching diagram count', () => {
  const panels = Array.from({ length: 25 }, (_, i) => ({ safeComposition: true, dialogue: [{ text: 'Line #' + (i + 1) + '.' }] }));
  panels[4].lessonGraphic = { rows: [] };
  const pages = panels.map((_, i) => ({ page: i + 1, panelNumbers: [i + 1] }));
  const evidence = [5, 25].map(panel => ({ panel, quote: '#' + panel + '.', issue: 'none' }));
  const report = { version: 6, status: 'passed', pages: 25, panels: 25, graphics: 1, redrawnPanels: 4, evidence };
  const verify = changes => publicationReview({ qualityVersion: 6, volumeReview: { ...report, ...changes } }, { panels }, pages, panels);
  assert.equal(publicationReview({}, {}, pages, panels), undefined);
  assert.equal(publicationReview({}, { panels }, pages, panels), null);
  assert.equal(verify({}).evidence[1].page, 25);
  for (const changes of [{ status: 'failed' }, { evidence: evidence.slice(0, 1) }, { graphics: 0 }, { pages: 24 },
    { redrawnPanels: 26 }, { evidence: [evidence[0], { ...evidence[1], quote: '#5.' }] },
    { evidence: [evidence[0], { ...evidence[1], issue: 'missing_transfer' }] }]) assert.equal(verify(changes), null);
});
