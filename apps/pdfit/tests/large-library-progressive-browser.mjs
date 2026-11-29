import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import express from 'express';
import { chromium } from 'playwright';

const total = 600;
const folder = 'Library';
const files = Array.from({ length: total }, (_, index) => ({
  name: `book-${String(index + 1).padStart(4, '0')}.pdf`,
  size: 1024 + index,
  modifiedAt: '2026-11-29T00:00:00.000Z',
}));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
let origin = process.env.PDFIT_TEST_BASE_URL;
let server;
if (!origin) {
  const app = express();
  const dist = resolve(import.meta.dirname, '..', 'dist');
  app.use(express.static(dist));
  app.get('*', (_request, response) => response.sendFile(resolve(dist, 'index.html')));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
}
const artifact = process.env.PDFIT_EVIDENCE_DIR;
if (artifact) await mkdir(artifact, { recursive: true });
const screenshot = (page, name) => artifact && page.screenshot({ path: resolve(artifact, name) });
const executablePath = process.env.PDFIT_TEST_CHROMIUM_PATH;
const browser = await chromium.launch({ headless: true, executablePath, channel: executablePath ? undefined : process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });

async function openLibrary(viewport) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
  await context.addInitScript(() => {
    localStorage.setItem('pdfit.library.view', 'list');
    localStorage.setItem('pdfit.language', 'en');
  });
  const requests = [];
  const pageErrors = [];
  let inFlight = 0;
  let peak = 0;
  await context.route((url) => url.origin === new URL(origin).origin && url.pathname.startsWith('/api/'), async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === '/api/folders/cache') return route.fulfill({ status: 404, json: {} });
    if (pathname === '/api/folders') return route.fulfill({ json: [{ name: folder, pdfCount: total, isRoot: true }] });
    if (pathname === '/api/folders/Library/files') return route.fulfill({ json: files });
    if (pathname === '/api/tags/folder/Library') return route.fulfill({ json: {} });
    if (pathname === '/api/tags/untagged-count') return route.fulfill({ json: { count: total } });
    if (pathname === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
    if (!pathname.endsWith('/thumbnail')) return route.fulfill({ json: [] });

    const name = pathname.split('/').at(-2);
    const method = request.method();
    const attempt = Number(searchParams.get('r') ?? 0);
    const queued = name === files[1].name && attempt === 0;
    const broken = name === files[0].name;
    requests.push({ name, method, attempt, status: queued ? 202 : 200 });
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 35));
    inFlight -= 1;
    if (queued) return route.fulfill({ status: 202, body: '' });
    return route.fulfill({ contentType: broken ? 'image/jpeg' : 'image/png', body: method === 'HEAD' ? '' : broken ? 'corrupt image' : png });
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(`${origin}/folder/${folder}`, { waitUntil: 'domcontentloaded' });
  const main = page.locator('main');
  const rowSelector = 'li.pdfit-pdf-row';
  await main.getByRole('link', { name: files[0].name, exact: true }).waitFor();
  return { context, page, main, rowSelector, requests, pageErrors, peak: () => peak };
}

try {
  const { context, page, main, rowSelector, requests, pageErrors, peak } = await openLibrary({ width: 1400, height: 900 });
  const list = main.locator('[data-library-total]');
  assert.equal(Number(await list.getAttribute('data-library-total')), total);
  const startRows = await main.locator(rowSelector).count();
  assert.ok(startRows >= 16 && startRows <= 64, `list mounted ${startRows} rows at the top`);
  assert.equal(await main.getByRole('link', { name: files.at(-1).name, exact: true }).count(), 0);

  await list.locator('[data-library-chunk="0"]').evaluate((chunk) => {
    const focusable = [...chunk.querySelectorAll('a[href], button:not([disabled])')].filter((node) =>
      node.tabIndex >= 0 && node.getClientRects().length && getComputedStyle(node).visibility === 'visible');
    focusable.at(-1).focus();
  });
  await page.keyboard.press('Tab');
  const focusedChunk = await page.evaluate(() => document.activeElement?.closest('[data-library-chunk]')?.dataset.libraryChunk);
  assert.equal(focusedChunk, '1', 'Tab should move into the next chunk');
  await page.evaluate(() => document.activeElement?.blur());

  const firstLink = main.getByRole('link', { name: files[0].name, exact: true });
  await firstLink.evaluate((link) => link.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() })));
  await main.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await main.getByRole('link', { name: files.at(-1).name, exact: true }).waitFor();
  assert.equal(await firstLink.count(), 1, 'drag source stays mounted while scrolling');
  await firstLink.evaluate((link) => link.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: new DataTransfer() })));
  await firstLink.waitFor({ state: 'detached' });
  const endRows = await main.locator(rowSelector).count();
  assert.ok(endRows <= 64, `list mounted ${endRows} rows at the bottom`);

  await main.evaluate((element) => { element.scrollTop = 0; });
  await firstLink.waitFor();
  const listCover = (filename) => main.getByRole('listitem').filter({ has: page.getByRole('link', { name: filename, exact: true }) }).getByTestId('pdf-cover-thumbnail');
  await listCover(files[0].name).and(page.locator('[data-cover-state="failed"]')).waitFor();
  await listCover(files[1].name).and(page.locator('[data-cover-state="ready"]')).waitFor();
  await page.evaluate(() => {
    window.auditCoverMounts = 0;
    const observer = new MutationObserver((changes) => {
      for (const change of changes) for (const node of change.addedNodes) {
        if (!(node instanceof Element)) continue;
        window.auditCoverMounts += Number(node.matches('[data-testid="pdf-cover-card"]')) + node.querySelectorAll('[data-testid="pdf-cover-card"]').length;
      }
    });
    observer.observe(document.querySelector('main'), { childList: true, subtree: true });
  });
  const beforeCovers = requests.length;
  await page.getByRole('button', { name: /cover view/i }).click();
  const grid = page.getByTestId('pdf-cover-grid');
  const cards = grid.getByTestId('pdf-cover-card');
  const cover = (filename) => cards.filter({ has: page.getByRole('link', { name: filename, exact: true }) }).getByTestId('pdf-cover-thumbnail');
  const broken = cover(files[0].name);
  const queued = cover(files[1].name);
  await broken.and(page.locator('[data-cover-state="failed"]')).waitFor();
  await queued.and(page.locator('[data-cover-state="ready"]')).waitFor();
  const coverMounted = await cards.count();
  const coverMounts = await page.evaluate(() => window.auditCoverMounts);
  assert.ok(coverMounted >= 10 && coverMounted <= 100, `cover mounted ${coverMounted} cards at the top`);
  assert.ok(coverMounts <= 100, `cover switch created ${coverMounts} DOM cards at the top`);
  const coverRequests = requests.slice(beforeCovers);
  const brokenRequests = coverRequests.filter(({ name }) => name === files[0].name);
  assert.deepEqual(brokenRequests.map(({ method, attempt }) => [method, attempt]), [['GET', 0], ['HEAD', 0], ['GET', 1]]);
  const queuedRequests = coverRequests.filter(({ name }) => name === files[1].name);
  assert.deepEqual(queuedRequests.slice(0, 2).map(({ method, status }) => [method, status]), [['GET', 202], ['HEAD', 202]]);
  // The cover view can reuse the already decoded image loaded by the list view.
  assert.ok(requests.some(({ name, method, attempt, status }) => name === files[1].name && method === 'GET' && attempt === 1 && status === 200));
  assert.ok(peak() <= 6, `thumbnail traffic reached ${peak()} connections`);
  assert.deepEqual(pageErrors, []);
  await screenshot(page, 'library-desktop.png');
  await context.close();

  const widths = [];
  for (const width of [390, 440]) {
    const narrow = await openLibrary({ width, height: 820 });
    await narrow.page.getByRole('button', { name: /cover view/i }).click();
    const narrowCards = narrow.page.getByTestId('pdf-cover-card');
    await narrowCards.first().waitFor();
    const bounds = await narrowCards.evaluateAll((nodes) => {
      const first = nodes[0].getBoundingClientRect();
      return { columns: nodes.filter((node) => node.getBoundingClientRect().top === first.top).length,
        overflow: document.querySelector('main').scrollWidth > document.querySelector('main').clientWidth };
    });
    assert.equal(bounds.columns, width === 390 ? 1 : 2, JSON.stringify(bounds));
    assert.equal(bounds.overflow, false);
    assert.deepEqual(narrow.pageErrors, []);
    widths.push({ width, ...bounds });
    await screenshot(narrow.page, `library-${width}.png`);
    await narrow.context.close();
  }

  const summary = { origin, total, startRows, endRows, focusedChunk, coverMounted, coverMounts, peakThumbnailRequests: peak(), brokenRequests, queuedRequests, widths };
  if (artifact) await writeFile(resolve(artifact, 'library-summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await browser.close();
  server?.close();
}
