import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { buildOutlinePdf } from '../../../packages/pdfit/tests/fixtures/outlinePdf.mjs';

const { PDFIT_TEST_ORIGIN: origin, PDFIT_TEST_ARTIFACT_DIR: output } = process.env;
assert.ok(origin && output, 'Set PDFIT_TEST_ORIGIN and PDFIT_TEST_ARTIFACT_DIR.');
await mkdir(output, { recursive: true });

const folder = 'OutlineScrollFixture';
const filename = 'Contents.pdf';
const viewerUrl = `/viewer/${folder}/${filename}`;
const pdf = Buffer.from(buildOutlinePdf({ outline: true }));
const entries = Array.from({ length: 100 }, (_, index) => ({
  key: String(index), title: `Section ${index + 1}`, depth: index % 3, page: index % 3 + 1,
}));
const browser = await chromium.launch({
  channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome',
});
const context = await browser.newContext({ baseURL: origin, locale: 'en-US', viewport: { width: 1440, height: 900 } });
context.setDefaultTimeout(12_000);
await context.addInitScript(() => localStorage.setItem('pdfit.language', 'en'));
await context.route('**/api/**', (route) => {
  const url = new URL(route.request().url());
  if (url.pathname === `/api/folders/${folder}/files/${filename}`) {
    return route.fulfill({ body: pdf, contentType: 'application/pdf' });
  }
  if (url.pathname === `/api/folders/${folder}/files/${filename}/page-edit`) {
    return route.fulfill({ json: { revision: 'outline-scroll-fixture', pageCount: 3 } });
  }
  if (url.pathname === `/api/outlines/${folder}/${filename}`) return route.fulfill({ json: { entries } });
  if (url.pathname === `/api/folders/${folder}/files`) {
    return route.fulfill({ json: [{ name: filename, size: pdf.length, modifiedAt: '2026-12-03T00:00:00Z' }] });
  }
  if (url.pathname === '/api/ocr/scan/pages') return route.fulfill({ json: { pages: [] } });
  if (route.request().method() === 'GET') return route.continue();
  return route.fulfill({ status: 204 });
});

const page = await context.newPage();
const errors = [];
const consoleErrors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});
const dialog = page.getByRole('dialog', { name: 'Table of contents', exact: true });
const openButton = page.getByTestId('viewer-outline-open');
const closeButton = dialog.getByRole('button', { name: 'Close', exact: true });
const list = dialog.getByTestId('pdf-outline-list');
const section = (number) => list.getByRole('button', { name: new RegExp(`^Section ${number} `) });
const positions = [];

async function snapshot(row) {
  return row.evaluate((button) => {
    const scroller = button.closest('ul').parentElement;
    return {
      scrollTop: scroller.scrollTop,
      rowTop: button.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
      viewportHeight: scroller.clientHeight,
    };
  });
}

async function checkReopen(row, close, label) {
  await row.scrollIntoViewIfNeeded();
  const before = await snapshot(row);
  assert.ok(before.scrollTop > 0 && before.rowTop >= 0 && before.rowTop < before.viewportHeight);
  await close();
  await dialog.waitFor({ state: 'hidden' });
  await openButton.click();
  const after = await snapshot(row);
  positions.push({ label, before, after });
  assert.ok(Math.abs(after.rowTop - before.rowTop) <= 1, `${label}: expected Section at ${before.rowTop}, got ${after.rowTop}`);
}

let failure;
await context.tracing.start({ screenshots: true, snapshots: true });
try {
  await page.goto(viewerUrl);
  await openButton.click();
  assert.equal((await snapshot(section(1))).scrollTop, 0);
  await checkReopen(section(45), () => closeButton.click(), 'Close button');
  await checkReopen(section(75), () => page.keyboard.press('Escape'), 'Escape');
  await page.screenshot({ path: join(output, 'reopened.png') });
  await page.reload();
  await openButton.click();
  assert.equal((await snapshot(section(1))).scrollTop, 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, []);
  console.log(JSON.stringify({ origin, viewerUrl, positions }));
} catch (error) {
  failure = error.message;
  await page.screenshot({ path: join(output, 'failure.png') }).catch(() => undefined);
  throw error;
} finally {
  await context.tracing.stop({ path: join(output, 'trace.zip') });
  await browser.close();
  await writeFile(join(output, 'results.json'), JSON.stringify({ origin, viewerUrl, positions, errors, consoleErrors, failure }, null, 2));
}
