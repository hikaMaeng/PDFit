import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { buildPdf } from '../../../packages/pdfit/tests/fixtures/pdfFixture.mjs';

const origin = process.env.PDFIT_VIEWER_RENDER_ORIGIN ?? 'http://127.0.0.1:15372';
const output = path.resolve(process.env.PDFIT_VIEWER_RENDER_OUTPUT ?? 'test/20261129/viewer-render-isolation');
const folder = '__viewer-render-isolation__';
const documents = new Map([
  ['Scroll.pdf', buildPdf({ width: 420, height: 1900, labels: ['First', 'Second', 'Third', 'Fourth', 'Fifth'] })],
  ['Spread.pdf', buildPdf({ width: 420, height: 940, labels: ['First', 'Second', 'Third', 'Fourth', 'Fifth'] })],
  ['Wide.pdf', buildPdf({ width: 1350, height: 1900, labels: ['Wide'] })],
]);
const timestamp = '2026-11-29T00:00:00.000Z';
const result = { origin, browser: null, assets: [], writes: [], scroll: [], spread: null, horizontal: null, annotation: null, resize: null, errors: [] };
const browser = await chromium.launch({
  channel: process.env.PDFIT_VIEWER_RENDER_BROWSER ?? 'chrome',
  args: ['--enable-unsafe-webgpu'],
});
result.browser = browser.version();
await mkdir(output, { recursive: true });

function rectFor(filename) {
  return { x: filename === 'Wide.pdf' ? 255 : 75, y: filename === 'Spread.pdf' ? 470 : 900, width: 200, height: 90 };
}

function bookmark(filename, pageIndex) {
  return {
    id: 'clip-' + pageIndex, folder, filename, pageIndex, rect: rectFor(filename),
    borderColor: '#bb1111', fillColor: null, fillOpacity: 0.2, comment: 'Clip ' + (pageIndex + 1),
    imageMimeType: 'image/png', imageUrl: '', createdAt: timestamp, updatedAt: timestamp,
  };
}

function annotation(documentId, filename, pageIndex) {
  return {
    id: 'note-' + pageIndex, documentId, pageIndex, type: 'rectangle', geometry: rectFor(filename),
    style: { color: '#229922', opacity: 1, strokeWidth: 5, fillColor: null }, createdAt: timestamp, updatedAt: timestamp,
  };
}

try {
  const context = await browser.newContext({ viewport: { width: 1500, height: 780 }, locale: 'ko-KR' });
  await context.addInitScript(() => {
    localStorage.setItem('pdfit.language', 'ko');
    window.pdfitFixtureViewportObservers = 0;
    window.ResizeObserver = class extends window.ResizeObserver {
      observe(element, options) {
        if (element.dataset.testid === 'pdfgpu-scroll-area') window.pdfitFixtureViewportObservers += 1;
        super.observe(element, options);
      }
    };
  });
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const { pathname } = url;
    const filename = decodeURIComponent(pathname.split('/').at(-1));
    if (request.method() !== 'GET' && request.method() !== 'HEAD') {
      const body = request.postDataJSON();
      result.writes.push({ pathname, method: request.method(), body });
      if (pathname === '/api/annotations' && request.method() === 'POST') {
        return route.fulfill({ json: { ...body, createdAt: timestamp, updatedAt: timestamp } });
      }
      return route.fulfill({ json: {} });
    }
    const content = documents.get(filename);
    if (pathname.startsWith('/api/folders/' + folder + '/files/') && content) {
      return route.fulfill({ body: content, contentType: 'application/pdf', headers: { 'cache-control': 'no-store' } });
    }
    if (pathname.startsWith('/api/bookmarks/' + folder + '/')) {
      return route.fulfill({ json: (filename === 'Spread.pdf' ? [2, 3] : [0]).map((pageIndex) => bookmark(filename, pageIndex)) });
    }
    if (pathname === '/api/annotations') {
      const documentId = url.searchParams.get('documentId');
      const name = decodeURIComponent(documentId.split('/').at(-1));
      return route.fulfill({ json: (name === 'Spread.pdf' ? [2, 3] : [0]).map((pageIndex) => annotation(documentId, name, pageIndex)) });
    }
    if (pathname.startsWith('/api/viewer-state/' + folder + '/')) {
      return route.fulfill({ json: {
        page: 1, scale: filename === 'Spread.pdf' ? 0.62 : 1.50, fitMode: 'none',
        viewMode: filename === 'Spread.pdf' ? 'double' : 'scroll',
        inverted: false, uiHidden: false, scrollTop: 0,
      } });
    }
    if (pathname.startsWith('/api/')) return route.fulfill({ json: [] });
    return route.continue();
  });
  const page = await context.newPage();
  page.on('response', (response) => {
    const pathname = new URL(response.url()).pathname;
    if (pathname.includes('PdfViewerPage') && !result.assets.includes(pathname)) result.assets.push(pathname);
  });
  page.on('pageerror', (error) => result.errors.push(error.message));

  const scrollArea = page.getByTestId('pdfgpu-scroll-area');
  const note = (index) => page.getByTestId('annotation-rectangle').and(page.locator('[data-annotation-id="note-' + index + '"]'));
  const clip = page.getByTestId('bookmark-page-overlay');
  const text = page.getByTestId('pdf-selectable-page');
  async function open(filename, pageNumber = 1) {
    await page.goto(origin + '/viewer/' + folder + '/' + filename + '?page=' + pageNumber);
    await page.waitForFunction(() => {
      const status = document.querySelector('[aria-label="viewer status"]')?.textContent ?? '';
      return status.includes('Backend: webgpu') && status.includes('Quality: detail') && status.includes('100%');
    });
  }

  async function move({ x = 0, y = 0 }) {
    return scrollArea.evaluate(async (viewport, offset) => {
      const regions = {
        page: '[data-pdfgpu-page-shell][data-page-index="0"]',
        annotation: '[data-annotation-id="note-0"]',
        bookmark: '[data-testid="bookmark-page-overlay"]',
        text: '[data-testid="pdf-selectable-page"][data-page-index="0"]',
      };
      const nodes = Object.fromEntries(Object.entries(regions).map(([kind, selector]) => [kind, document.querySelector(selector)]));
      const points = Object.fromEntries(Object.entries(nodes).map(([kind, node]) => [kind, node?.getBoundingClientRect()]));
      const before = { x: viewport.scrollLeft, y: viewport.scrollTop };
      viewport.scrollLeft += offset.x;
      viewport.scrollTop += offset.y;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      return {
        x: viewport.scrollLeft - before.x,
        y: viewport.scrollTop - before.y,
        scrollTop: viewport.scrollTop,
        delta: Object.fromEntries(Object.entries(nodes).map(([kind, node]) => {
          const old = points[kind];
          const current = node?.getBoundingClientRect();
          return [kind, {
            x: current && old ? current.x - old.x : null,
            y: current && old ? current.y - old.y : null,
            sameNode: node === document.querySelector(regions[kind]),
          }];
        })),
      };
    }, { x, y });
  }

  function assertAligned(sample, axis) {
    assert.notEqual(sample[axis], 0, 'The document actually moved');
    for (const [kind, delta] of Object.entries(sample.delta)) {
      assert.equal(delta.sameNode, true, kind + ' kept its DOM node');
      assert.equal(typeof delta[axis], 'number', kind + ' geometry is available');
      assert.ok(Math.abs(delta[axis] + sample[axis]) <= 1, kind + ' moved with the viewport: ' + JSON.stringify(sample));
    }
  }

  await open('Scroll.pdf');
  await note(0).waitFor();
  await clip.waitFor();
  await text.waitFor();
  await page.screenshot({ path: path.join(output, 'scroll-before.png') });
  for (const pixels of [60, -20, -20, -20, 25]) {
    const sample = await move({ y: pixels });
    result.scroll.push(sample);
    assertAligned(sample, 'y');
  }
  const saved = await page.waitForResponse((response) => {
    const request = response.request();
    return response.url().includes('/api/viewer-state/' + folder + '/Scroll.pdf') && request.method() === 'PUT'
      && request.postDataJSON().scrollTop === result.scroll.at(-1).scrollTop;
  }, { timeout: 8000 });
  assert.ok(saved.ok());
  await page.screenshot({ path: path.join(output, 'scroll-after.png') });

  const previousAnnotationWrites = result.writes.filter(({ pathname }) => pathname.startsWith('/api/annotations')).length;
  const target = await note(0).boundingBox();
  assert.ok(target);
  await page.mouse.move(target.x + target.width / 2, target.y + 1);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2 + 40, target.y + 30, { steps: 40 });
  const preview = await note(0).boundingBox();
  assert.ok(preview && preview.x > target.x + 20, 'The drag preview moved the selected shape');
  assert.equal(result.writes.filter(({ pathname }) => pathname.startsWith('/api/annotations')).length, previousAnnotationWrites);
  const patch = page.waitForResponse((response) => response.url().includes('/api/annotations/note-0') && response.request().method() === 'PATCH');
  await page.mouse.up();
  result.annotation = (await patch).request().postDataJSON();
  assert.ok(result.annotation.geometry.x > rectFor('Scroll.pdf').x);
  assert.ok(result.annotation.geometry.y > rectFor('Scroll.pdf').y);

  await page.getByRole('button', { name: '자유 그리기', exact: true }).click();
  const inkCreated = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/annotations');
  await page.mouse.move(target.x + 25, target.y - 60);
  await page.mouse.down();
  for (let step = 1; step <= 24; step += 1) {
    await page.mouse.move(target.x + 25 + step * 3, target.y - 60 + Math.sin(step / 3) * 15);
  }
  await page.mouse.up();
  const ink = (await inkCreated).request().postDataJSON();
  assert.equal(ink.type, 'ink');
  assert.ok(ink.geometry.points.length > 4);
  await page.getByTestId('annotation-ink').waitFor();

  await open('Spread.pdf', 3);
  await note(2).waitFor();
  await note(3).waitFor();
  result.spread = await page.evaluate(() => {
    const visible = document.querySelector('[data-testid="pdfgpu-scroll-area"]').getBoundingClientRect();
    const pages = Array.from(document.querySelectorAll('[data-pdfgpu-page-shell]')).filter((shell) => {
      const bounds = shell.getBoundingClientRect();
      return bounds.bottom > visible.top && bounds.top < visible.bottom;
    }).map((shell) => Number(shell.dataset.pageIndex) + 1);
    return { pages, annotationIds: Array.from(document.querySelectorAll('[data-annotation-id]'), (element) => element.dataset.annotationId) };
  });
  assert.ok(result.spread.pages.includes(3) && result.spread.pages.includes(4));
  assert.deepEqual(result.spread.annotationIds, ['note-2', 'note-3']);
  await page.screenshot({ path: path.join(output, 'spread.png') });

  await open('Wide.pdf');
  await note(0).waitFor();
  await clip.waitFor();
  await text.waitFor();
  result.horizontal = await move({ x: 80 });
  assertAligned(result.horizontal, 'x');
  await page.screenshot({ path: path.join(output, 'horizontal.png') });

  await page.getByRole('button', { name: '가로 너비 맞춤', exact: true }).click();
  const isWidthFitted = () => {
    const viewport = document.querySelector('[data-testid="pdfgpu-scroll-area"]');
    const shell = viewport.querySelector('[data-pdfgpu-page-shell][data-page-index="0"]');
    return Math.abs(shell.getBoundingClientRect().width - viewport.clientWidth) <= 1;
  };
  await page.waitForFunction(isWidthFitted);
  await page.setViewportSize({ width: 1210, height: 730 });
  await page.waitForFunction(isWidthFitted);
  result.resize = await scrollArea.evaluate((viewport) => ({
    viewportWidth: viewport.clientWidth,
    pageWidth: viewport.querySelector('[data-pdfgpu-page-shell][data-page-index="0"]').getBoundingClientRect().width,
    viewportObservers: window.pdfitFixtureViewportObservers,
  }));
  assert.equal(result.resize.viewportObservers, 1, 'Only the core observes the PDF viewport size');
  await page.screenshot({ path: path.join(output, 'resized-width-fit.png') });
  assert.deepEqual(result.errors, []);
  assert.ok(!result.writes.some(({ pathname }) => pathname === '/api/folders/refresh'), 'Free did not refresh the library to find a Drive id');
  console.log(JSON.stringify({ origin, assertions: 'passed', output }));
} finally {
  await writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
  await browser.close();
}
