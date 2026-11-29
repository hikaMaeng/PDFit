import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { buildOutlinePdf } from '../../../packages/pdfit/tests/fixtures/outlinePdf.mjs';

const { PDFIT_TEST_ORIGIN: origin, PDFIT_TEST_ARTIFACT_DIR: artifacts } = process.env;
const selected = (process.env.PDFIT_TEST_POPUPS ?? '').split(',').filter(Boolean);
assert.ok(origin && artifacts, 'Set PDFIT_TEST_ORIGIN and PDFIT_TEST_ARTIFACT_DIR.');
await mkdir(artifacts, { recursive: true });

const folder = 'TitleBarFixture';
const filename = 'Title bars.pdf';
const url = `/viewer/${folder}/${encodeURIComponent(filename)}`;
const pdf = Buffer.from(buildOutlinePdf({ outline: true }));
const clip = {
  id: 'title-bar-clip', folder, filename, pageIndex: 0, rect: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 },
  borderColor: '#f59e0b', fillColor: null, fillOpacity: 0.25, comment: 'Fixture clip',
  imageMimeType: 'image/png',
  imageUrl: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z',
};
const job = { id: 'fixture-scan', status: 'running', startPage: 1, pageCount: 3, activePages: [2], processedPages: 1 };
const viewerState = { page: 1, scale: 1, viewMode: 'single', fitMode: 'page', scrollTop: 0, inverted: false };
const results = [];
const pageErrors = [];
const consoleErrors = [];
const browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
const palette = (page) => page.getByRole('complementary', { name: 'PDF annotation tools' });
const clips = (page) => page.getByRole('complementary', { name: 'Book bookmarks' });
const titleBar = (popup) => popup.locator('[data-viewer-popup-title-bar]');

async function fixture(context) {
  await context.addInitScript(() => localStorage.setItem('pdfit.language', 'en'));
  await context.route('**/api/**', (route) => {
    const requestUrl = new URL(route.request().url());
    const endpoint = decodeURIComponent(requestUrl.pathname);
    const method = route.request().method();
    if (endpoint === `/api/folders/${folder}/files/${filename}`) {
      return route.fulfill({ body: pdf, contentType: 'application/pdf' });
    }
    if (endpoint.startsWith('/api/viewer-state/')) return route.fulfill({ json: viewerState });
    if (endpoint.startsWith('/api/bookmarks/')) return route.fulfill({ json: [clip] });
    if (endpoint === '/api/book-bot/sessions') {
      return route.fulfill({ json: requestUrl.searchParams.has('id') ? { session: null } : { sessions: [] } });
    }
    if (endpoint === '/api/book-comments') return route.fulfill({ json: { comments: [], page: 1, total: 0 } });
    if (endpoint === '/api/ocr/scan') return route.fulfill({ json: { job } });
    if (endpoint === '/api/ocr/scan/pages') return route.fulfill({ json: { pages: [0] } });
    if (endpoint === '/api/ocr/page') return route.fulfill({ status: 204 });
    if (endpoint === '/api/annotations' || endpoint.startsWith('/api/tags/book/') ||
        endpoint === `/api/folders/${folder}/files` || endpoint === '/api/folders/refresh') {
      return route.fulfill({ json: [] });
    }
    if (endpoint.startsWith('/api/outlines/')) return route.fulfill({ json: { entries: [{ title: 'Fixture contents', page: 1 }] } });
    return method === 'GET' ? route.continue() : route.fulfill({ status: 204 });
  });
}

async function bounds(locator) {
  const box = await locator.boundingBox();
  assert.ok(box, `Expected a visible box for ${locator}`);
  return box;
}

async function pointOnBar(bar, side, touch) {
  return bar.evaluate((node, { side, touch }) => {
    const box = node.getBoundingClientRect();
    const controls = [...node.querySelectorAll('button, input, a[href]')].map((control) => control.getBoundingClientRect());
    // Chromium expands nearby button targets for touch, even beyond their hit boxes for a mouse.
    const distance = touch ? Math.min(26, box.width / 3) : 0;
    const limit = touch ? box.width / 2 : 3;
    for (let inset = 2; inset < limit; inset += 6) {
      const x = side === 'left' ? box.left + inset : box.right - inset;
      for (const y of [box.top + box.height / 2, box.top + 2, box.bottom - 3]) {
        const overControl = controls.some(({ left, right, top, bottom }) =>
          x >= left - distance && x <= right + distance && y >= top - distance && y <= bottom + distance);
        if (!overControl && node.contains(document.elementFromPoint(x, y))) return { x, y };
      }
    }
    throw new Error(`No free space on the ${side} edge of the title bar`);
  }, { side, touch });
}

async function drag(page, session, start, dx, dy) {
  const end = { x: start.x + dx, y: start.y + dy };
  if (session) {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    try { await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] }); }
    finally { await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
    return;
  }
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try { await page.mouse.move(end.x, end.y, { steps: 8 }); }
  finally { await page.mouse.up(); }
}

function assertMove(before, after, dx, dy, label) {
  assert.ok(Math.abs(after.x - before.x - dx) <= 1 && Math.abs(after.y - before.y - dy) <= 1,
    `${label}: expected (${dx}, ${dy}), got (${after.x - before.x}, ${after.y - before.y})`);
  assert.ok(Math.abs(after.width - before.width) <= 1 && Math.abs(after.height - before.height) <= 1, label);
}

async function activate(control, tap) {
  if (tap) await control.tap();
  else await control.click();
}

const cases = [
  { id: 'bot', trigger: (p) => button(p, 'Bot'), popup: (p) => dialog(p, 'Bot'),
    action: async (popup, tap) => {
      await activate(button(popup, 'Chat history'), tap);
      await button(popup, 'Conversation').waitFor();
    }, close: 'Close' },
  { id: 'comments', trigger: (p) => button(p, 'Comments'), popup: (p) => dialog(p, 'Comments'),
    action: async (popup, tap) => {
      const filter = button(popup, 'Current page');
      await activate(filter, tap);
      assert.equal(await filter.getAttribute('aria-pressed'), 'true');
    }, close: 'Close' },
  { id: 'ocr', trigger: (p) => p.getByTestId('page-ocr-open'), popup: (p) => p.getByTestId('page-ocr-dialog'),
    action: async (popup, tap) => {
      await activate(button(popup, 'Next page'), tap);
      assert.equal(await popup.getAttribute('aria-label'), 'Page 2 text');
    }, close: 'Close' },
  { id: 'contents', trigger: (p) => p.getByTestId('viewer-outline-open'), popup: (p) => dialog(p, 'Table of contents'), close: 'Close' },
  { id: 'scan-status', trigger: (p) => button(p, 'Scan status'), popup: (p) => dialog(p, 'Scan status'), close: 'Close' },
  { id: 'scan-pages', trigger: (p) => p.getByRole('button', { name: /2 1 total/ }), popup: (p) => dialog(p, 'Pages in progress'), close: 'Close' },
  { id: 'download', trigger: (p) => p.getByTestId('document-export-open'), popup: (p) => p.getByRole('dialog', { name: /^Download document/ }), close: 'Cancel' },
  { id: 'image', trigger: (p) => button(p, 'Image adjustments'), popup: (p) => dialog(p, 'Image adjustments'),
    prepare: (popup, tap) => activate(button(popup, 'Grayscale'), tap),
    action: async (popup, tap) => {
      const reset = button(popup, 'Reset');
      await activate(reset, tap);
      assert.equal(await reset.getAttribute('aria-disabled'), 'true');
    } },
  { id: 'background', trigger: (p) => button(p, 'Background color'), popup: (p) => dialog(p, 'Background color'),
    dismiss: (popup, tap) => activate(button(popup, 'Navy'), tap) },
  { id: 'annotation-style', trigger: (p) => button(palette(p), 'Annotation style'), popup: (p) => dialog(p, 'Annotation style') },
  { id: 'tool-palette', popup: palette,
    action: async (popup, tap) => {
      await activate(button(popup, 'Collapse tool palette'), tap);
      await button(popup, 'Expand tool palette').waitFor();
      await activate(button(popup, 'Expand tool palette'), tap);
    } },
  { id: 'clips', trigger: (p) => button(palette(p), 'Clips'), popup: clips, close: 'Close' },
  { id: 'clip-editor', setup: (p, tap) => activate(button(palette(p), 'Clips'), tap),
    trigger: (p) => clips(p).getByTestId('bookmark-card').filter({ hasText: clip.comment }),
    popup: (p) => dialog(p, 'Edit bookmark'), close: 'Cancel' },
];

async function checkTitle(test, touch) {
  const context = await browser.newContext({ baseURL: origin, viewport: { width: 1250, height: 900 },
    locale: 'en-US', ...(touch ? { hasTouch: true, isMobile: true } : {}) });
  context.setDefaultTimeout(10_000);
  await fixture(context);
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  const input = touch ? 'touch' : 'mouse';
  page.on('pageerror', (error) => pageErrors.push({ id: test.id, input, message: error.message }));
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push({ id: test.id, input, message: message.text() });
  });
  try {
    await page.goto(url);
    await page.getByRole('status', { name: 'viewer status' }).filter({ hasText: /Backend:\s*webgpu.*Quality:\s*detail/ }).waitFor({ state: 'attached' });
    if (test.setup) await test.setup(page, touch);
    if (test.trigger) await activate(test.trigger(page), touch);
    const popup = test.popup(page);
    const bar = titleBar(popup);
    await bar.waitFor();
    if (test.prepare) await test.prepare(popup, touch);
    await bar.click({ trial: true });
    const session = touch ? await context.newCDPSession(page) : null;
    const before = await bounds(popup);
    const dx = before.x + before.width + 75 < 1250 ? 65 : -65;
    const dy = before.y + before.height + 65 < 900 ? 46 : -46;
    await drag(page, session, await pointOnBar(bar, 'right', touch), dx, dy);
    const moved = await bounds(popup);
    assertMove(before, moved, dx, dy, `${test.id} ${input} right edge`);

    if (test.id !== 'tool-palette') {
      await drag(page, session, await pointOnBar(bar, 'left', touch), -dx / 2, -dy / 2);
      assertMove(moved, await bounds(popup), -dx / 2, -dy / 2, `${test.id} ${input} left edge`);
    }
    if (!touch) {
      const current = await bounds(popup);
      await bar.press('Shift+ArrowRight');
      assertMove(current, await bounds(popup), 20, 0, `${test.id} keyboard`);
      await page.screenshot({ path: path.join(artifacts, `${test.id}.png`), animations: 'disabled' });
    }
    const after = await bounds(popup);
    if (test.action) {
      await test.action(popup, touch);
      assertMove(after, await bounds(popup), 0, 0, `${test.id} title button`);
    }
    if (test.dismiss) await test.dismiss(popup, touch);
    else if (test.close) await activate(button(popup, test.close), touch);
    else if (test.trigger) await page.keyboard.press('Escape');
    if (test.trigger) await popup.waitFor({ state: 'hidden' });

    results.push({ id: test.id, input, before, moved, after });
    console.log(`PASS ${input} ${test.id}`);
  } catch (error) {
    await page.screenshot({ path: path.join(artifacts, `failed-${input}-${test.id}.png`), animations: 'disabled' });
    await context.tracing.stop({ path: path.join(artifacts, `failed-${input}-${test.id}.zip`) });
    throw error;
  } finally {
    await context.close();
  }
}

try {
  for (const test of cases.filter(({ id }) => !selected.length || selected.includes(id))) {
    await checkTitle(test, false);
    await checkTitle(test, true);
  }
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
} finally {
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({ url: new URL(url, origin), results, pageErrors, consoleErrors }, null, 2));
  await browser.close();
}
