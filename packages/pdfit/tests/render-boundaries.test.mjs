import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { popupPreview } from '../dist/front/hooks/useViewerPopupGeometry.js';
import { getOcrScanModel } from '../dist/front/model/ocrScanModel.js';
import { scanKeys, toolbarLabels } from '../dist/front/components/ViewerToolbar/resource.js';
import { pdfitMessage } from '../dist/front/i18n/messages.js';
import { pageScrollbarStatus, pageStatuses } from '../dist/front/components/PdfGpuViewer/pageScrollbarStatus.js';
import { StudyComicQueue } from '../dist/front/components/study-comic/queue.js';

test('drag previews share a frame, restore inline styles and cancel pending work', t => {
  const frames = new Map();
  for (const key of ['requestAnimationFrame', 'cancelAnimationFrame']) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
  }
  let id = 0;
  globalThis.requestAnimationFrame = fn => { frames.set(++id, fn); return id; };
  globalThis.cancelAnimationFrame = key => frames.delete(key);
  const original = { left: '', top: '5px', width: '50%', height: '' };
  const style = { ...original };
  const drag = popupPreview(style);
  const rect = { x: 10, y: 20, width: 400, height: 300 };
  drag.preview(rect);
  drag.preview({ ...rect, x: 30 });
  assert.equal(id, 1);
  assert.deepEqual(style, original);
  frames.get(id)();
  frames.clear();
  assert.deepEqual(style, { left: '30px', top: '20px', width: '400px', height: '300px' });
  drag.preview(rect);
  drag.reset();
  assert.equal(frames.size, 0);
  assert.deepEqual(style, original);
});

test('scan pages ignore progress ticks while controls ignore idle page refreshes', async t => {
  let job = { id: 'j', status: 'running', pageCount: 10, startPage: 1, activePages: [2],
    processedPages: 0, modelPages: { 2: 'running' } };
  const saved = { pages: [0], blankPages: [] };
  t.mock.method(globalThis, 'fetch', async url =>
    Response.json(url.startsWith('/api/ocr/scan/pages') ? saved : { job }));
  const model = getOcrScanModel('render', 'sample.pdf', '1');
  await model.refreshPages();
  assert.equal(model.getControlsVersion(), 0);
  assert.equal(model.getPageStatus().pages.get(0), 'saved');
  await model.refresh();
  await flush();
  const first = model.getPageStatus();
  assert.equal(first.job.modelPages[2], 'running');
  const version = model.getControlsVersion();
  job = { ...job, processedPages: 1 };
  await model.refresh();
  await flush();
  assert.equal(model.getPageStatus(), first);
  assert.ok(model.getControlsVersion() > version);
  job = { ...job, modelPages: { 2: 'queued' } };
  await model.refresh();
  assert.equal(model.getPageStatus().job.modelPages[2], 'queued');
  saved.blankPages = [1];
  await model.refreshPages();
  assert.equal(model.getPageStatus().pages.get(1), 'blank');
});

test('the scrollbar preserves OCR states until a page has saved text and a nonempty script', () => {
  const speech = { pageIndex: 0, total: 2, ready: 2 };
  for (const scan of [undefined, 'unsaved', 'blank', 'queued', 'inferring']) {
    assert.equal(pageScrollbarStatus(scan, speech), scan);
  }
  assert.equal(pageScrollbarStatus('saved'), 'saved');
  assert.equal(pageScrollbarStatus('saved', { pageIndex: 0, total: 0, ready: 0 }), 'saved');
});

test('Pages lists seven stages in reading order and shares navigation markers, including partial audio', () => {
  assert.equal(toolbarLabels.pages, 'Pages');
  assert.deepEqual(scanKeys.legend.map(([stage, key]) => [stage, pdfitMessage('ko', key)]), [
    ['unsaved', '미스캔'], ['queued', '큐'], ['inferring', '스캔중'], ['blank', '없음'],
    ['saved', '완료'], ['script', '낭독준비'], ['audio', '음성준비'],
  ]);
  const markers = {
    job: { status: 'running', modelPages: { 2: 'queued', 3: 'running' } },
    pages: new Map([[2, 'saved'], [3, 'blank'], [4, 'saved'], [5, 'saved'], [6, 'saved'], [7, 'saved']]),
    speech: new Map([0, 1, 2, 3, 5, 6, 7].map(pageIndex =>
      [pageIndex, { pageIndex, total: 2, ready: pageIndex < 5 ? 2 : pageIndex - 5 }])),
  };
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(pageStatuses(markers)),
    ['unsaved', 'queued', 'inferring', 'blank', 'saved', 'script', 'partial', 'audio']);
  assert.equal(pageStatuses(null)(1), undefined);
});

test('one scrollbar lane follows speech generation and deletion without changing OCR controls', async t => {
  const saved = { pages: [0, 1], blankPages: [] };
  t.mock.method(globalThis, 'fetch', async () => Response.json(saved));
  const model = getOcrScanModel('render', 'speech.pdf', '1');
  await model.refreshPages();
  const pages = model.getPageStatus().pages;
  const stage = (markers, index) => pageStatuses(markers)(index + 1);
  assert.equal(stage(model.getPageStatus(), 1), 'saved');
  for (const [ready, expected] of [[0, 'script'], [1, 'partial'], [2, 'audio'], [1, 'partial'], [0, 'script']]) {
    saved.speechPages = [{ pageIndex: 1, ready, total: 2 }];
    await model.refreshPages();
    const markers = model.getPageStatus();
    assert.equal(markers.pages, pages);
    assert.equal(markers.speech.get(1).ready, ready);
    assert.equal(markers.speech.has(0), false);
    assert.equal(stage(markers, 0), 'saved');
    assert.equal(stage(markers, 1), expected);
    await model.refreshPages();
    assert.equal(model.getPageStatus(), markers);
  }
  delete saved.speechPages;
  await model.refreshPages();
  assert.equal(model.getPageStatus().speech.size, 0);
  assert.equal(stage(model.getPageStatus(), 1), 'saved');
  assert.equal(model.getControlsVersion(), 0);
});

test('comic polling skips duplicate rows and equal responses but publishes progress and ordering', async t => {
  const queue = new StudyComicQueue();
  const a = { id: 'a', jobId: '1', status: 'queued' };
  const b = { ...a, id: 'b' };
  let rows = [a, b, b];
  t.mock.method(globalThis, 'fetch', async () => Response.json(rows));
  const poll = async () => {
    const stop = queue.watch();
    try { await flush(); } finally { stop(); }
  };
  await poll();
  const first = queue.tasks.get('a');
  assert.equal(queue.tasks.size, 2);
  await poll();
  assert.equal(queue.getVersion(), 1);
  rows = [a, { ...b, status: 'running' }];
  await poll();
  assert.equal(queue.tasks.get('a'), first);
  assert.equal(queue.tasks.get('b').status, 'running');
  rows.reverse();
  await poll();
  assert.deepEqual([...queue.tasks.keys()], ['b', 'a']);
  assert.equal(queue.getVersion(), 3);
});
