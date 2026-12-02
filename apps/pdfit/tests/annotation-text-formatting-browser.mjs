import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createPageNumberPdf } from './acceptance/lib/pdf-fixtures.mjs';

const origin = process.env.PDFIT_TEST_ORIGIN ?? 'http://127.0.0.1:15217';
const screenshots = process.env.PDFIT_TEST_SCREENSHOTS;
const folder = `codex-text-box-${Date.now()}`;
const folderPath = `/api/folders/${folder}`;
const browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });

async function request(path, options) {
  const response = await fetch(new URL(path, origin), options);
  assert(response.ok, `${options?.method ?? 'GET'} ${path} returned ${response.status}`);
  return response.status === 204 ? null : response.json();
}

async function verify(filename) {
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1440, height: 940 } });
  const errors = [];
  const ids = new Set();
  page.on('pageerror', (error) => errors.push(error.message));
  const write = async (method, action, status = 200, id) => {
    const [response] = await Promise.all([
      page.waitForResponse((result) => {
        const path = new URL(result.url()).pathname;
        return path === (id ? `/api/annotations/${id}` : '/api/annotations') && result.request().method() === method;
      }, { timeout: 8000 }),
      action(),
    ]);
    assert.equal(response.status(), status);
    return status === 204 ? null : response.json();
  };

  const textTool = page.getByRole('button', { name: '텍스트 추가', exact: true });
  const toolbar = page.getByRole('group', { name: '텍스트 상자 서식' });
  const editor = page.getByRole('textbox', { name: '텍스트 상자 입력' });
  const shape = (id) => page.getByTestId('annotation-text').and(page.locator(`[data-annotation-id="${id}"]`));
  const size = (value) => toolbar.getByText(String(value), { exact: true }).waitFor();
  const click = (name) => toolbar.getByRole('button', { name, exact: true }).click();
  const textToolDecoration = () => textTool.evaluate((button) => {
    const { borderTopWidth, boxShadow, outlineStyle } = getComputedStyle(button);
    return { borderTopWidth, boxShadow, outlineStyle };
  });
  const plainButton = { borderTopWidth: '0px', boxShadow: 'none', outlineStyle: 'none' };

  try {
    await page.addInitScript(() => {
      localStorage.setItem('pdfit.language', 'ko');
      localStorage.setItem('pdfit.color-mode', 'dark');
    });
    await page.goto(`${origin}/viewer/${folder}/${filename}`);
    await textTool.waitFor();
    assert.equal(await textTool.getAttribute('aria-pressed'), 'false');
    assert.deepEqual(await textToolDecoration(), plainButton, 'inactive text tool has no decoration');
    const inactiveColor = await textTool.evaluate((button) => getComputedStyle(button).backgroundColor);
    const shell = page.locator('[data-pdfgpu-page-shell][data-page-index="0"]');
    await shell.waitFor();
    const bounds = await shell.boundingBox();
    assert(bounds, 'first page rendered');
    await textTool.click();
    assert.equal(await textTool.getAttribute('aria-pressed'), 'true');
    assert.notEqual(await textTool.evaluate((button) => getComputedStyle(button).backgroundColor), inactiveColor);
    assert.notEqual((await textToolDecoration()).boxShadow, 'none', 'pressed state is outlined');

    await page.mouse.click(bounds.x + bounds.width * 0.24, bounds.y + bounds.height * 0.24);
    await editor.fill('글자색과 배경색 브라우저 검증');
    const created = await write('POST', () => editor.press('Control+Enter'), 201);
    ids.add(created.id);
    const box = shape(created.id);
    await box.waitFor();
    await size(16);

    const larger = await write('PATCH', () => click('글자 크기 늘리기'), 200, created.id);
    assert.equal(larger.geometry.fontSize, 17);
    await size(17);
    const smaller = await write('PATCH', () => click('글자 크기 줄이기'), 200, created.id);
    assert.equal(smaller.geometry.fontSize, 16);
    await size(16);

    const font = page.getByRole('dialog', { name: '글자색' });
    const opacity = (dialog) => dialog.getByRole('slider', { name: '불투명도 (%)' });
    await click('글자색');
    const blue = await write('PATCH', () => font.getByRole('button', { name: '#2563eb' }).click(), 200, created.id);
    assert.equal(blue.style.color, '#2563eb');
    const fontAlpha = await write('PATCH', () => opacity(font).press('ArrowLeft'), 200, created.id);
    assert.equal(fontAlpha.style.opacity, 0.99);
    await page.keyboard.press('Escape');
    await page.locator('.MuiPopover-root').waitFor({ state: 'detached' });

    const background = page.getByRole('dialog', { name: '배경색' });
    const selectYellow = () => background.getByRole('button', { name: '#facc15' }).click();
    await click('배경색');
    const yellow = await write('PATCH', selectYellow, 200, created.id);
    assert.equal(yellow.style.fillColor, '#facc15');
    const clear = await write('PATCH', () => background.getByRole('button', { name: '투명', exact: true }).click(), 200, created.id);
    assert.equal(clear.style.fillColor, null);
    assert.equal(await box.locator('div').evaluate((text) => getComputedStyle(text).backgroundColor), 'rgba(0, 0, 0, 0)');
    await write('PATCH', selectYellow, 200, created.id);
    const sliderBounds = await background.locator('.MuiSlider-root').boundingBox();
    assert(sliderBounds);
    const backgroundAlpha = await write('PATCH', () => page.mouse.click(sliderBounds.x + sliderBounds.width / 2, sliderBounds.y + sliderBounds.height / 2), 200, created.id);
    assert(backgroundAlpha.style.fillOpacity > 0.35 && backgroundAlpha.style.fillOpacity < 0.65, JSON.stringify(backgroundAlpha.style));
    assert.equal(backgroundAlpha.style.opacity, 0.99);
    if (screenshots) await page.screenshot({ path: join(screenshots, 'palette.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await page.locator('.MuiPopover-root').waitFor({ state: 'detached' });

    const dragBox = async (locator, deltaX, deltaY) => {
      const rect = await locator.boundingBox();
      assert(rect);
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await page.mouse.down();
      await page.mouse.move(rect.x + rect.width / 2 + deltaX, rect.y + rect.height / 2 + deltaY, { steps: 5 });
      await page.mouse.up();
    };
    const moved = await write('PATCH', () => dragBox(box, 35, 22), 200, created.id);
    assert(moved.geometry.x > created.geometry.x && moved.geometry.y > created.geometry.y);
    const resized = await write('PATCH', () => dragBox(page.getByTestId('annotation-resize-se'), 30, 24), 200, created.id);
    assert(resized.geometry.width > created.geometry.width && resized.geometry.height > created.geometry.height);
    await box.dblclick();
    assert.equal(await editor.inputValue(), created.geometry.text);
    const text = '편집 후 유지되는 글자색과 배경색';
    await editor.fill(text);
    const edited = await write('PATCH', () => editor.press('Control+Enter'), 200, created.id);
    assert.deepEqual(edited.style, backgroundAlpha.style);

    const oldId = randomUUID();
    ids.add(oldId);
    await request('/api/annotations', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: oldId, documentId: created.documentId, pageIndex: 0, type: 'text',
        geometry: { ...created.geometry, y: created.geometry.y + 125, text: '기존 텍스트 상자', fontSize: 21 },
        style: { color: '#dc2626', opacity: 0.4, strokeWidth: 1, fillColor: '#2563eb' },
      }),
    });
    await page.reload();
    await box.getByText(text).waitFor();
    const colors = await box.locator('div').evaluate((element) => {
      const { color, backgroundColor } = getComputedStyle(element);
      return { color, backgroundColor };
    });
    assert.equal(colors.color, 'rgba(37, 99, 235, 0.99)');
    assert.match(colors.backgroundColor, /rgba\(250, 204, 21, 0\.[0-9]+\)/);
    const legacyColors = await shape(oldId).locator('div').evaluate((element) => {
      const { color, backgroundColor } = getComputedStyle(element);
      return { color, backgroundColor };
    });
    assert.deepEqual(legacyColors, { color: 'rgba(220, 38, 38, 0.4)', backgroundColor: 'rgba(0, 0, 0, 0)' });

    assert.equal(await textTool.getAttribute('aria-pressed'), 'false');
    const geometry = () => box.evaluate((element) => ['x', 'y', 'width', 'height'].map((name) => element.getAttribute(name)));
    const before = await geometry();
    await dragBox(box, 25, 15);
    assert.deepEqual(await geometry(), before, 'dragging with text tool off leaves the box at the same page coordinates');
    const saved = await request('/api/annotations?' + new URLSearchParams({ documentId: created.documentId }));
    assert.deepEqual(saved.find(({ id }) => id === created.id).geometry, edited.geometry);
    assert.equal(await toolbar.count(), 0);
    assert.equal(await page.getByTestId('annotation-selection').count(), 0);

    await textTool.click();
    await box.click();
    await toolbar.waitFor();
    await textTool.click();
    await toolbar.waitFor({ state: 'hidden' });
    assert.equal(await textTool.getAttribute('aria-pressed'), 'false');
    assert.deepEqual(await textToolDecoration(), plainButton, 'pointer toggle removes the outline');
    if (screenshots) {
      await page.mouse.move(100, 90);
      await page.screenshot({ path: join(screenshots, 'text-toggle-off.png'), animations: 'disabled' });
    }
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    assert(await textTool.evaluate((button) => button.matches(':focus-visible')));
    assert.equal((await textToolDecoration()).outlineStyle, 'solid', 'keyboard focus remains visible');
    await textTool.click();
    await box.click();
    await toolbar.waitFor();
    if (screenshots) await page.screenshot({ path: join(screenshots, 'toolbar.png'), animations: 'disabled' });
    await write('DELETE', () => click('텍스트 상자 삭제'), 204, created.id);
    await box.waitFor({ state: 'detached' });
    await write('POST', () => page.getByRole('button', { name: '실행 취소' }).click(), 201);
    await box.waitFor();
    await write('DELETE', () => page.getByRole('button', { name: '다시 실행' }).click(), 204, created.id);
    await page.reload();
    await shape(oldId).waitFor();
    assert.equal(await box.count(), 0);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine: 'gpu', status: 'passed', fontOpacity: fontAlpha.style.opacity, backgroundOpacity: backgroundAlpha.style.fillOpacity, colors }));
  } finally {
    if (screenshots && ids.size === 0) {
      await page.screenshot({ path: join(screenshots, 'setup.png'), animations: 'disabled' }).catch(() => {});
    }
    for (const id of ids) await request(`/api/annotations/${id}`, { method: 'DELETE' });
    await page.close();
  }
}

let folderCreated = false;
try {
  if (screenshots) await mkdir(screenshots, { recursive: true });
  await request('/api/folders', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: folder }),
  });
  folderCreated = true;
  const filename = 'text-box.pdf';
  const pdf = await createPageNumberPdf(browser, 1, 'PDFit text box');
  const form = new FormData();
  form.append('files', new Blob([pdf], { type: 'application/pdf' }), filename);
  await request(`${folderPath}/files`, { method: 'POST', body: form });
  await verify(filename);
} finally {
  if (folderCreated) await request(folderPath, { method: 'DELETE' });
  await browser.close();
}
