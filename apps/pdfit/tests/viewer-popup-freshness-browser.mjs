import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { buildOutlinePdf } from '../../../packages/pdfit/tests/fixtures/outlinePdf.mjs';

const { PDFIT_TEST_ORIGIN: origin, PDFIT_TEST_OUTPUT: output } = process.env;
assert.ok(origin && output, 'Set PDFIT_TEST_ORIGIN to a disposable Free instance and PDFIT_TEST_OUTPUT to an evidence directory.');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });
const context = await browser.newContext({ baseURL: origin, locale: 'en-US', viewport: { width: 1440, height: 1000 } });
context.setDefaultTimeout(12_000);
await context.tracing.start({ screenshots: true, snapshots: true });
const pages = await Promise.all([context.newPage(), context.newPage()]);
const [left, right] = pages;
const results = [];
const errors = [];
for (const page of pages) page.on('pageerror', (error) => errors.push(error.message));
const folder = `PopupFreshness-${randomUUID().slice(0, 8)}`;
const filename = 'Popups.pdf';
const file = `/api/folders/${folder}/files/${filename}`;
const bookUrl = `/viewer/${folder}/${filename}?page=1`;
let id;
let annotationId;
const pass = (name) => { results.push(name); console.log(`PASS ${name}`); };

async function ok(response) {
  if (!response.ok()) assert.fail(`${response.status()} ${response.url()} ${await response.text()}`);
  return response;
}

try {
  const pdf = await buildOutlinePdf({ outline: true });
  await ok(await context.request.post('/api/folders', { data: { name: folder } }));
  await ok(await context.request.post(`/api/folders/${folder}/files`, { multipart: {
    files: { name: filename, mimeType: 'application/pdf', buffer: Buffer.from(pdf) },
  } }));
  const version = await (await ok(await context.request.get(`${file}/page-edit`))).json();
  const image = await sharp({ create: { width: 30, height: 30, channels: 3, background: '#f59e0b' } }).png().toBuffer();
  const clip = await (await ok(await context.request.post(`/api/bookmarks/${folder}/${filename}`, {
    headers: { 'X-Pdfit-Page-Revision': version.revision },
    data: { pageIndex: 0, rect: { x: 0.15, y: 0.2, width: 0.2, height: 0.1 }, borderColor: '#f59e0b', comment: 'Original clip',
      imageMimeType: 'image/png', imageBase64: image.toString('base64') },
  }))).json();
  id = clip.id;
  await Promise.all(pages.map(async (page) => {
    await page.goto(bookUrl);
    await page.locator('[data-pdfgpu-page-shell="true"][data-page-index="0"]').waitFor();
    await page.getByRole('button', { name: 'Comments', exact: true }).click();
    await page.getByRole('dialog', { name: 'Comments', exact: true }).getByTitle('Move comments window').waitFor();
  }));

  const comments = (page) => page.getByRole('dialog', { name: 'Comments', exact: true });
  const original = await comments(left).boundingBox();
  await comments(right).getByTitle('Move comments window').press('Shift+ArrowLeft');
  await comments(left).evaluate((element, x) => new Promise((resolve, reject) => {
    const deadline = performance.now() + 5000;
    const wait = () => {
      if (Math.abs(element.getBoundingClientRect().x - x) < 1) resolve();
      else if (performance.now() > deadline) reject(new Error('Open popup did not adopt the other tab’s position.'));
      else requestAnimationFrame(wait);
    };
    wait();
  }), original.x - 20);
  pass('Open popup adopts a saved position from another tab');

  await right.evaluate(() => localStorage.setItem('pdfit.language', 'ko'));
  await left.waitForFunction(() => document.documentElement.lang === 'ko');
  assert.equal(await left.getByRole('dialog', { name: '코멘트', exact: true }).count(), 1);
  await right.evaluate(() => localStorage.setItem('pdfit.language', 'en'));
  await left.waitForFunction(() => document.documentElement.lang === 'en');
  // A storage write has no event in its own page. Reload the writer with the restored language.
  await right.reload();
  await comments(left).getByRole('button', { name: 'Close', exact: true }).click();
  pass('Open popup labels follow language changes from another tab');

  await Promise.all(pages.map(async (page) => {
    await page.getByRole('button', { name: 'Clips', exact: true }).click();
    await page.getByTestId('bookmark-card').filter({ hasText: 'Original clip' }).click();
    await page.getByTestId('bookmark-editor').waitFor();
  }));
  const editor = (page) => page.getByTestId('bookmark-editor');
  await editor(left).getByRole('textbox', { name: 'Comment', exact: true }).fill('Local draft');
  const remoteSave = right.waitForResponse((response) => response.url().endsWith(`/api/bookmarks/${id}`) && response.request().method() === 'PATCH');
  await editor(right).getByTestId('bookmark-border-color-3b82f6').click();
  await editor(right).getByRole('button', { name: 'Save', exact: true }).click();
  await ok(await remoteSave);
  const blue = editor(left).getByTestId('bookmark-border-color-3b82f6');
  await blue.evaluate((node) => new Promise((resolve, reject) => {
    const deadline = performance.now() + 5000;
    const wait = () => {
      if (getComputedStyle(node).borderTopWidth === '3px') resolve();
      else if (performance.now() > deadline) reject(new Error('The untouched draft field did not receive the peer edit.'));
      else requestAnimationFrame(wait);
    };
    wait();
  }));
  assert.equal(await editor(left).getByRole('textbox', { name: 'Comment', exact: true }).inputValue(), 'Local draft');
  await ok(await context.request.patch(`/api/bookmarks/${id}`, { data: { borderColor: '#22c55e' } }));
  const manualRead = left.waitForResponse((response) => response.url().includes(`/api/bookmarks/${folder}/${filename}`) && response.request().method() === 'GET');
  await editor(left).getByRole('button', { name: 'Refresh', exact: true }).click();
  await ok(await manualRead);
  const green = editor(left).getByTestId('bookmark-border-color-22c55e');
  await green.waitFor();
  assert.equal(await green.evaluate((node) => getComputedStyle(node).borderTopWidth), '3px');
  assert.equal(await editor(left).getByRole('textbox', { name: 'Comment', exact: true }).inputValue(), 'Local draft');
  pass('Manual bookmark refresh fetches server data while preserving the draft');
  await left.screenshot({ path: path.join(output, 'bookmark-draft.png') });
  const localSave = left.waitForResponse((response) => response.url().endsWith(`/api/bookmarks/${id}`) && response.request().method() === 'PATCH');
  await editor(left).getByRole('button', { name: 'Save', exact: true }).click();
  const saved = await ok(await localSave);
  assert.deepEqual(saved.request().postDataJSON(), { comment: 'Local draft' });
  assert.equal((await saved.json()).borderColor, '#22c55e');
  await right.getByTestId('bookmark-card').filter({ hasText: 'Local draft' }).waitFor();
  pass('Open bookmark editor merges unrelated fields and writes only local edits');

  await left.getByTestId('bookmark-card').filter({ hasText: 'Local draft' }).click();
  await right.getByTestId('viewer-bookmark-card-delete').click();
  await editor(left).waitFor({ state: 'hidden' });
  id = undefined;
  pass('Deleted bookmark closes the open editor in the other tab');

  await right.getByRole('button', { name: 'Rectangle', exact: true }).click();
  const shownPage = right.locator('[data-pdfgpu-page-shell="true"][data-page-index="0"]');
  const rect = await shownPage.boundingBox();
  const start = { x: rect.x + rect.width * 0.55, y: rect.y + Math.min(rect.height * 0.20, 120) };
  const created = right.waitForResponse((response) => response.url().endsWith('/api/annotations') && response.request().method() === 'POST');
  await right.mouse.move(start.x, start.y);
  await right.mouse.down();
  await right.mouse.move(start.x + 70, start.y + 50, { steps: 5 });
  await right.mouse.up();
  annotationId = (await (await ok(await created)).json()).id;
  await left.getByTestId('annotation-rectangle').waitFor({ state: 'attached' });
  pass('A saved annotation appears in the other viewer without reloading it');
  assert.deepEqual(errors, []);
} catch (error) {
  await left.screenshot({ path: path.join(output, 'failure.png') }).catch(() => undefined);
  throw error;
} finally {
  if (id) await context.request.delete(`/api/bookmarks/${id}`).catch(() => undefined);
  if (annotationId) await context.request.delete(`/api/annotations/${annotationId}`).catch(() => undefined);
  await context.request.delete(`/api/folders/${folder}`).catch(() => undefined);
  await writeFile(path.join(output, 'result.json'), JSON.stringify({ origin, results, errors }, null, 2));
  await context.tracing.stop({ path: path.join(output, 'trace.zip') });
  await browser.close();
}
