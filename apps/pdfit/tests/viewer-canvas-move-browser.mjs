import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { buildPdf } from '../../../packages/pdfit/tests/fixtures/pdfFixture.mjs';

const origin = process.env.PDFIT_TEST_ORIGIN ?? 'http://127.0.0.1:15203';
const run = process.env.PDFIT_TEST_RUN ?? new Date().toISOString().replaceAll(/\D/g, '').slice(0, 14);
const output = resolve('test', run.slice(0, 8), `${run.slice(8)}_viewer-canvas-move-headless-browser-test`);
const folder = '__canvas-move-browser__';
const filename = 'Fixture.pdf';
const url = `${origin}/viewer/${folder}/${filename}?page=1`;
const label = 'Canvas movement';
const pdf = buildPdf({ labels: [label, 'Second page', 'Third page', 'Fourth page'] });
const timestamp = new Date().toISOString();
const annotation = {
  id: 'canvas-fixture-rectangle', documentId: `${folder}/${filename}`, pageIndex: 0, type: 'rectangle',
  geometry: { x: 55, y: 240, width: 80, height: 40 },
  style: { color: '#ff0000', opacity: 1, strokeWidth: 2, fillColor: null },
  createdAt: timestamp, updatedAt: timestamp,
};
const initialView = { page: 1, scale: 1, fitMode: 'none', viewMode: 'single', scrollTop: 0, inverted: false, uiHidden: false };
const result = { url, browser: '', checks: [], pageErrors: [], annotationWrites: [] };

await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });
const context = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1440, height: 960 } });
result.browser = browser.version();
await context.tracing.start({ screenshots: true, snapshots: true });
await context.addInitScript(() => localStorage.setItem('pdfit.language', 'ko'));
await context.route('**/api/**', async (route) => {
  const { pathname } = new URL(route.request().url());
  const method = route.request().method();
  if (pathname === `/api/folders/${folder}/files/${filename}`) {
    return route.fulfill({ body: pdf, contentType: 'application/pdf', headers: { 'accept-ranges': 'bytes', 'cache-control': 'no-store' } });
  }
  if (pathname === '/api/annotations') {
    if (method !== 'GET') result.annotationWrites.push(method);
    return route.fulfill({ json: method === 'GET' ? [annotation] : {} });
  }
  if (pathname.startsWith('/api/viewer-state/')) return route.fulfill({ json: initialView });
  if (pathname.startsWith('/api/progress/')) return route.fulfill({ json: { page: 1 } });
  if (pathname === '/api/bookmarks' || pathname.endsWith('/files')) return route.fulfill({ json: [] });
  if (pathname === '/api/settings/translations') return route.fulfill({ json: { translations: [] } });
  if (method !== 'GET' || process.env.PDFIT_TEST_STATIC === '1') return route.fulfill({ json: {} });
  return route.continue();
});

const page = await context.newPage();
page.on('pageerror', (error) => result.pageErrors.push(error.message));
const frame = page.getByTestId('viewer-canvas-frame');
const shell = (index) => page.getByTestId('pdfgpu-page-shell').and(page.locator(`[data-page-index="${index}"]`));
const button = (name) => page.getByRole('button', { name, exact: true });
const mode = button('이동');
const actions = page.getByRole('group', { name: '이동', exact: true });
const reset = actions.getByRole('button', { name: '캔버스 위치 초기화' });
const left = actions.getByRole('button', { name: '캔버스 왼쪽 정렬' });
const right = actions.getByRole('button', { name: '캔버스 오른쪽 정렬' });
const text = page.getByTestId('pdf-selectable-page').getByText(label, { exact: true });
const rectangle = page.getByTestId('annotation-rectangle');
const zoom = page.getByRole('textbox', { name: '확대/축소 비율' });
const status = page.getByRole('status', { name: 'viewer status' });

async function bounds(locator) {
  await locator.waitFor();
  const box = await locator.boundingBox();
  assert.ok(box);
  return box;
}

function closeTo(actual, expected, description, tolerance = 1) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${description}: ${actual}, expected ${expected}`);
}

async function drag(x, y, dx, dy) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  await page.mouse.up();
}

async function screenshot(name, inside, outside) {
  const png = await page.screenshot({ path: resolve(output, `${name}.png`), animations: 'disabled' });
  if (!inside) return;
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixel = ({ x, y }) => {
    const offset = (Math.floor(y) * info.width + Math.floor(x)) * info.channels;
    return [...data.subarray(offset, offset + 3)];
  };
  const paper = pixel(inside);
  assert.ok(paper.every((value) => value >= 245), `Expected paper at ${JSON.stringify(inside)}, got ${paper}`);
  assert.deepEqual(pixel(outside), [58, 58, 58]);
}

async function alignAndCheck(control, index, side) {
  await control.click();
  const canvas = await bounds(frame);
  const pdfPage = await bounds(shell(index));
  const expected = side === 'left' ? canvas.x : canvas.x + canvas.width;
  const actual = side === 'left' ? pdfPage.x : pdfPage.x + pdfPage.width;
  closeTo(actual, expected, `${side} page edge`);
  return { canvas, pdfPage, actual, expected };
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await status.filter({ hasText: /Backend: webgpu.*Quality: detail/ }).waitFor({ state: 'attached', timeout: 30_000 });
  await page.getByTestId('viewer-load-progress-panel').waitFor({ state: 'hidden' });
  const original = await bounds(shell(0));
  const originalText = await bounds(text);
  const originalAnnotation = await bounds(rectangle);
  const originalButton = await bounds(mode);
  assert.equal((await mode.innerText()).trim(), '이동');
  await mode.screenshot({ path: resolve(output, 'move-label.png') });
  assert.equal(await mode.getAttribute('aria-pressed'), 'false');
  await actions.waitFor({ state: 'hidden' });

  await mode.click();
  assert.equal(await mode.getAttribute('aria-pressed'), 'true');
  const actionBox = await bounds(actions);
  closeTo(actionBox.x, originalButton.x + originalButton.width + 6, 'actions beside toggle', 8);
  closeTo(actionBox.y + actionBox.height / 2, originalButton.y + originalButton.height / 2, 'actions vertically aligned');
  await drag(originalText.x + 5, originalText.y + 5, -135, 72);
  const shifted = await bounds(shell(0));
  closeTo(shifted.x - original.x, -135, 'drag left');
  closeTo(shifted.y - original.y, 72, 'drag down');
  assert.equal(shifted.width, original.width);
  assert.deepEqual(await bounds(mode), originalButton);
  for (const [item, before] of [[text, originalText], [rectangle, originalAnnotation]]) {
    const after = await bounds(item);
    closeTo(after.x - before.x, -135, 'layer moved left');
    closeTo(after.y - before.y, 72, 'layer moved down');
  }
  assert.equal(await page.evaluate(() => window.getSelection().toString()), '');
  await drag(shifted.x + 100, shifted.y + 180, 60, -90);
  const shiftedBack = await bounds(shell(0));
  closeTo(shiftedBack.x - shifted.x, 60, 'drag right');
  closeTo(shiftedBack.y - shifted.y, -90, 'drag up');
  result.checks.push({ name: 'four-direction drag, fixed toolbar, aligned text and annotation', original, shifted, shiftedBack });

  const leftAligned = await alignAndCheck(left, 0, 'left');
  const leftSampleY = leftAligned.pdfPage.y + leftAligned.pdfPage.height * 0.67;
  await screenshot('left', { x: leftAligned.canvas.x + 3, y: leftSampleY }, { x: leftAligned.canvas.x + leftAligned.canvas.width - 25, y: leftSampleY });
  const rightAligned = await alignAndCheck(right, 0, 'right');
  const rightSampleY = rightAligned.pdfPage.y + rightAligned.pdfPage.height * 0.67;
  await screenshot('right', { x: rightAligned.canvas.x + rightAligned.canvas.width - 3, y: rightSampleY }, { x: rightAligned.canvas.x + 90, y: rightSampleY });
  closeTo(rightAligned.pdfPage.y, shiftedBack.y, 'horizontal alignment preserves vertical position');

  const pen = button('자유 그리기');
  await pen.click();
  assert.equal(await pen.getAttribute('aria-pressed'), 'true');
  assert.equal(await mode.getAttribute('aria-pressed'), 'false');
  await actions.waitFor({ state: 'hidden' });
  closeTo((await bounds(shell(0))).x, rightAligned.pdfPage.x, 'tool change preserves position');
  await pen.click();
  const movedText = await bounds(text);
  await drag(movedText.x + 1, movedText.y + movedText.height / 2, movedText.width - 2, 0);
  assert.equal((await page.evaluate(() => window.getSelection().toString())).trim(), label);
  await mode.click();
  await reset.click();
  assert.deepEqual(await bounds(shell(0)), original);
  assert.equal(await page.evaluate(() => window.getSelection().toString()), '');
  result.checks.push({ name: 'single-page edges and pixels, tool switching, text selection, reset', left: leftAligned.actual, right: rightAligned.actual });

  await button('두 페이지 보기').click();
  await button('세로 높이 맞춤').click();
  await bounds(shell(1));
  await alignAndCheck(left, 0, 'left');
  await alignAndCheck(right, 1, 'right');
  await screenshot('spread-right');
  await reset.click();
  result.checks.push({ name: 'spread aligns by the outer edges of both pages' });

  await button('한 페이지 보기').click();
  await zoom.fill('500');
  await zoom.press('Enter');
  const wide = await bounds(shell(0));
  const canvas = await bounds(frame);
  assert.ok(wide.width > canvas.width);
  await alignAndCheck(right, 0, 'right');
  await alignAndCheck(left, 0, 'left');
  await reset.click();
  closeTo((await bounds(shell(0))).x, wide.x, 'reset after overflow');
  result.checks.push({ name: 'left and right edges at 500% zoom', width: wide.width, frameWidth: canvas.width });

  await page.setViewportSize({ width: 390, height: 844 });
  await zoom.fill('45');
  await zoom.press('Enter');
  await alignAndCheck(right, 0, 'right');
  await screenshot('narrow-right');
  await mode.click();
  await actions.waitFor({ state: 'hidden' });
  assert.deepEqual(result.pageErrors, []);
  assert.deepEqual(result.annotationWrites, []);
  result.checks.push({ name: 'narrow viewport, actions hide, no annotation writes or page errors' });
  console.log(`PASS WebGPU canvas movement (${result.checks.length} groups) at ${url}`);
} catch (error) {
  result.failure = error.message;
  await screenshot('failure').catch(() => {});
  throw error;
} finally {
  await context.tracing.stop({ path: resolve(output, 'trace.zip') });
  await writeFile(resolve(output, 'result.json'), JSON.stringify(result, null, 2));
  await browser.close();
}
