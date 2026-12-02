import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { buildPdf } from '../../../packages/pdfit/tests/fixtures/pdfFixture.mjs';

const { PDFIT_TEST_ORIGIN: origin, PDFIT_TEST_ARTIFACT_DIR: artifacts } = process.env;
assert.ok(origin && artifacts, 'Set PDFIT_TEST_ORIGIN and PDFIT_TEST_ARTIFACT_DIR for an isolated Free runtime.');
await mkdir(artifacts, { recursive: true });

const folder = `PopupOCR-${randomUUID().slice(0, 8)}`;
const filename = 'Two page reader.pdf';
const folderUrl = `${origin}/api/folders/${folder}`;
const query = `/viewer/${folder}/${encodeURIComponent(filename)}?engine=legacy&page=1`;
const checks = [];
const pageErrors = [];
const pass = (check) => { checks.push(check); console.log(`PASS ${check}`); };
const post = (url, data) => fetch(`${origin}${url}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
});

assert.equal((await fetch(`${origin}/health`)).status, 200);
assert.equal((await post('/api/folders', { name: folder })).status, 200);
let browser;
try {
  const upload = new FormData();
  const pdf = buildPdf({ labels: ['First page fixture', 'Second page fixture'] });
  upload.set('files', new Blob([pdf], { type: 'application/pdf' }), filename);
  assert.equal((await fetch(`${folderUrl}/files`, { method: 'POST', body: upload })).status, 200);

  browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });
  const context = await browser.newContext({ baseURL: origin, locale: 'en-US', viewport: { width: 1440, height: 900 } });
  context.setDefaultTimeout(10_000);
  await context.addInitScript(() => {
    localStorage.setItem('pdfit.language', 'en');
    window.ocrFixtureFocusEvents = 0;
    window.addEventListener('focus', () => { window.ocrFixtureFocusEvents += 1; });
  });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const writer = await context.newPage();
  const reader = await context.newPage();
  for (const page of [writer, reader]) page.on('pageerror', (error) => pageErrors.push(error.message));
  const popup = (page) => page.getByTestId('page-ocr-dialog');
  const button = (page, name) => popup(page).getByRole('button', { name, exact: true });
  const editor = (page) => popup(page).getByRole('textbox', { name: 'Page text (Markdown)' });
  const render = (page, text) => popup(page).getByTestId('page-ocr-text').getByText(text, { exact: true });
  const focusCount = (page) => page.evaluate(() => window.ocrFixtureFocusEvents);
  const open = async (page) => {
    const events = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/events');
    await page.goto(query);
    assert.equal((await events).status(), 200);
    await page.getByTestId('page-ocr-open').click();
    await button(page, 'Scan page').waitFor();
  };
  const save = async (text) => {
    await button(writer, 'Edit').click();
    await editor(writer).fill(text);
    await button(writer, 'Save').click();
    await render(writer, text).waitFor();
  };

  try {
    await open(writer);
    await open(reader);
    const focusBeforeScan = await focusCount(reader);
    await button(writer, 'Scan page').click();
    await render(reader, 'First page fixture').waitFor();
    assert.equal(await focusCount(reader), focusBeforeScan);
    await render(writer, 'First page fixture').waitFor();
    pass('A scan in another tab updates an open unscanned page without a focus event');

    const focusBeforeSave = await focusCount(reader);
    await save('First correction from the other tab');
    await render(reader, 'First correction from the other tab').waitFor();
    assert.equal(await focusCount(reader), focusBeforeSave);
    pass('An open page receives an OCR correction from another tab');

    await button(reader, 'Edit').click();
    await editor(reader).fill('Unsaved reader draft');
    await save('A newer correction from the other tab');
    assert.equal(await editor(reader).inputValue(), 'Unsaved reader draft');
    await button(reader, 'Cancel').click();
    await render(reader, 'A newer correction from the other tab').waitFor();
    pass('An incoming OCR revision preserves the draft and appears when editing is cancelled');

    await button(reader, 'Next page').click();
    await button(reader, 'Scan page').waitFor();
    assert.equal((await post('/api/ocr/scan', { folder, filename, startPage: 2 })).status, 202);
    await render(reader, 'Second page fixture').waitFor();
    await render(writer, 'A newer correction from the other tab').waitFor();
    pass('The document scan updates only the affected open page');
    const refresh = reader.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === '/api/ocr/page' && url.searchParams.get('pageIndex') === '1' && response.request().method() === 'GET';
    });
    await button(reader, 'Refresh').click();
    assert.equal((await refresh).status(), 200);
    await render(reader, 'Second page fixture').waitFor();
    pass('Manual refresh reloads the visible saved page without scanning it again');
    assert.deepEqual(pageErrors, []);
    await reader.screenshot({ path: path.join(artifacts, 'ocr-updated-page.png') });
  } catch (error) {
    await reader.screenshot({ path: path.join(artifacts, 'ocr-failure.png') }).catch(() => undefined);
    throw error;
  } finally {
    await context.tracing.stop({ path: path.join(artifacts, 'ocr-two-tabs.zip') });
  }
} finally {
  await browser?.close();
  const cleanupStatus = (await fetch(folderUrl, { method: 'DELETE' })).status;
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({ origin, checks, pageErrors, cleanupStatus }, null, 2));
  assert.equal(cleanupStatus, 200);
}
