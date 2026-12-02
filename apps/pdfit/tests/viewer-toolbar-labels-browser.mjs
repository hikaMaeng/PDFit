import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createPageNumberPdf } from './acceptance/lib/pdf-fixtures.mjs';

const folder = 'Toolbar fixture';
const files = { light: 'Toolbar.pdf', dark: 'Toolbar GPU.pdf' };
const origin = process.env.PDFIT_TEST_ORIGIN ?? 'http://127.0.0.1:15213';
const ocrPath = '/api/ocr/page';
const browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });

try {
  const fixtureRoot = process.env.PDFIT_TOOLBAR_FIXTURE_ROOT;
  if (fixtureRoot) {
    const fixtureFolder = join(fixtureRoot, folder);
    await mkdir(fixtureFolder, { recursive: true });
    const pdf = await createPageNumberPdf(browser, 3, 'Toolbar fixture');
    for (const filename of Object.values(files)) await writeFile(join(fixtureFolder, filename), pdf, { flag: 'wx' });
  } else {
    await verifyToolbar();
  }
} finally {
  await browser.close();
}

async function verifyToolbar() {
  const runId = process.env.PDFIT_TEST_RUN ?? new Date().toISOString().replaceAll(/\D/g, '').slice(0, 14);
  const output = new URL(`../../../test/${runId.slice(0, 8)}/${runId.slice(8)}_viewer-toolbar-labels/`, import.meta.url);
  await mkdir(output, { recursive: true });
  const results = [];

  for (const [colorScheme, filename] of Object.entries(files)) {
    const filePath = `/api/folders/${encodeURIComponent(folder)}/files/${encodeURIComponent(filename)}`;
    const viewerPath = `/viewer/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}`;
    const pdf = await fetch(`${origin}${filePath}`);
    assert.equal(pdf.status, 200, 'fixture available in the mounted library');
    const pdfBytes = Buffer.from(await pdf.arrayBuffer());
    assert.equal(pdfBytes.subarray(0, 5).toString(), '%PDF-');
    const seededPage = await fetch(`${origin}${ocrPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder, filename, pageIndex: 0 }),
    });
    assert.equal(seededPage.status, 200);
    assert.equal((await seededPage.json()).text.trim(), 'Toolbar fixture Page 1 of 3');

    const context = await browser.newContext({ locale: 'ko-KR', colorScheme, acceptDownloads: true, viewport: { width: 1440, height: 900 } });
    try {
      await context.addInitScript((mode) => {
        localStorage.setItem('pdfit.language', 'ko');
        localStorage.setItem('pdfit.color-mode', mode);
        Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
      }, colorScheme);
      const page = await context.newPage();
      const errors = [];
      const consoleErrors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
      await page.goto(`${origin}${viewerPath}?page=1`);
      const toolbar = page.getByRole('toolbar', { name: 'viewer controls' });
      await toolbar.getByTestId('viewer-page-indicator').getByText('/ 3', { exact: true }).waitFor();
      await page.getByTestId('viewer-load-progress-panel').waitFor({ state: 'hidden' });
      const gpuStatus = page.getByRole('status', { name: 'viewer status' });
      await gpuStatus.waitFor({ state: 'attached' });
      const backend = (await gpuStatus.textContent()).split(' · ')[0].replace('Backend: ', '');
      const title = page.locator('header').filter({ hasText: filename });
      const translate = toolbar.getByRole('button', { name: '번역', exact: true });
      const ocr = toolbar.getByRole('button', { name: '페이지 텍스트 읽기' });
      const download = toolbar.getByRole('button', { name: '문서 다운로드' });
      const scan = toolbar.getByRole('button', { name: '스캔 상태' });
      const startPage = toolbar.getByRole('spinbutton', { name: '스캔 시작 페이지' });
      const start = toolbar.getByRole('button', { name: '시작', exact: true });
      await title.waitFor();
      assert.equal(await title.getByTestId('page-ocr-open').count(), 0);
      assert.equal(await title.getByTestId('document-export-open').count(), 0);
      await download.getByText('Download', { exact: true }).waitFor();
      await translate.getByText('Translate', { exact: true }).waitFor();
      await ocr.getByText('OCR', { exact: true }).waitFor();
      await scan.getByText('Scan', { exact: true }).waitFor();

      const sizes = [];
      for (const width of [1440, 375]) {
        await page.setViewportSize({ width, height: 900 });
        const layout = await toolbar.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const buttons = [...element.querySelectorAll('button:has([lang="en"])')];
          const rows = new Set(buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
          const captions = buttons.map((button) => {
            const caption = button.querySelector('[lang="en"]');
            const icon = button.querySelector('svg');
            const bounds = button.getBoundingClientRect();
            return {
              text: caption?.textContent,
              fontSize: caption && getComputedStyle(caption).fontSize,
              inside: bounds.left >= rect.left && bounds.right <= rect.right,
              underIcon: caption && icon && caption.getBoundingClientRect().top >= icon.getBoundingClientRect().bottom,
            };
          });
          return { rows: rows.size, height: rect.height, overflow: element.scrollWidth - element.clientWidth, captions };
        });
        assert.equal(layout.overflow, 0);
        assert.ok(width === 1440 ? layout.rows === 1 : layout.rows > 1, `${width}px toolbar rows`);
        assert.deepEqual(layout.captions.map(({ text }) => text), ['1 Page', '2 Pages', 'Scroll', 'Fit Width', 'Fit Height', 'Zoom −', 'Zoom +', 'Image', 'Background', 'Deskew', 'Download', 'Comments', 'Bot', 'Translate', 'OCR', 'Scan', 'Search', 'Contents', 'Index', 'Prev', 'Next']);
        assert.ok(layout.captions.every(({ fontSize, inside, underIcon }) => fontSize === '10px' && inside && underIcon));
        const divider = await ocr.evaluate((button) => {
          const style = getComputedStyle(button.parentElement);
          return { width: style.borderInlineStartWidth, style: style.borderInlineStartStyle, color: style.borderInlineStartColor };
        });
        assert.equal(divider.width, '1px');
        assert.equal(divider.style, 'solid');
        const boxes = await Promise.all([translate, ocr, scan, startPage, start].map((locator) => locator.boundingBox()));
        assert.ok(boxes.every(Boolean));
        const center = boxes[0].y + boxes[0].height / 2;
        assert.ok(boxes.every((box) => Math.abs(box.y + box.height / 2 - center) <= 1));
        assert.ok(boxes.every((box, index) => index === 0 || box.x >= boxes[index - 1].x + boxes[index - 1].width));
        await toolbar.screenshot({ path: fileURLToPath(new URL(`${colorScheme}-${width}.png`, output)) });
        sizes.push({ width, rows: layout.rows, height: layout.height, divider });
      }

      const single = toolbar.getByRole('button', { name: '한 페이지 보기' });
      const double = toolbar.getByRole('button', { name: '두 페이지 보기' });
      await double.click();
      assert.equal(await double.getAttribute('aria-pressed'), 'true');
      await toolbar.getByTestId('spread-cover-alone').getByText('Cover', { exact: true }).waitFor();
      await single.click();
      assert.equal(await single.getAttribute('aria-pressed'), 'true');
      const zoom = toolbar.getByRole('textbox', { name: '확대/축소 비율' });
      await zoom.fill('137');
      await zoom.press('Enter');
      assert.equal(await zoom.inputValue(), '137');
      const pageNumber = toolbar.getByRole('textbox', { name: '페이지 번호' });
      await pageNumber.fill('2');
      await pageNumber.press('Enter');
      const pageOcr = await verifyPageOcr(page, ocr, pageNumber, output, colorScheme);

      await scan.click();
      const scanDialog = page.getByRole('dialog', { name: '스캔 상태' });
      await scanDialog.getByRole('listitem').nth(2).getByRole('button').click();
      await scanDialog.waitFor({ state: 'hidden' });
      assert.equal(await pageNumber.inputValue(), '3');
      await startPage.fill('3');
      await start.click();
      await toolbar.getByTitle('100% 완료, 남은 예상 시간 00:00').waitFor();

      await toolbar.getByRole('button', { name: '찾아보기', exact: true }).click();
      const index = page.getByRole('dialog', { name: '찾아보기', exact: true });
      await index.getByRole('button', { name: 'OCR 텍스트 붙여넣기' }).waitFor();
      await index.getByRole('button', { name: '닫기', exact: true }).click();
      await index.waitFor({ state: 'hidden' });

      await download.click();
      const downloadDialog = page.getByRole('dialog', { name: '문서 다운로드' });
      const downloading = page.waitForEvent('download');
      await downloadDialog.getByRole('button', { name: '다운로드', exact: true }).click();
      const saved = await downloading;
      assert.equal(saved.suggestedFilename(), filename);
      assert.deepEqual(await readFile(await saved.path()), pdfBytes);
      assert.deepEqual(errors, []);
      results.push({ colorScheme, backend, sizes, pageOcr, batchProgress: 100, downloadedBytes: pdfBytes.length, pageErrors: errors, consoleErrors });
      console.log(`PASS ${colorScheme} (${backend}): OCR and Scan group, page OCR, batch scan, navigation and ${pdfBytes.length}-byte download`);
    } finally {
      await context.close();
    }
  }

  await writeFile(new URL('result.json', output), JSON.stringify({ origin, results }, null, 2));
}

async function verifyPageOcr(page, open, viewerPageInput, output, colorScheme) {
  const requests = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname !== ocrPath) return;
    const method = request.method();
    requests.push({ method, pageIndex: method === 'GET' ? Number(url.searchParams.get('pageIndex')) : request.postDataJSON().pageIndex });
  });
  const dialogFor = (number) => page.getByRole('dialog', { name: `${number}페이지 텍스트` });
  const previous = (dialog) => dialog.getByRole('button', { name: '이전 페이지' });
  const next = (dialog) => dialog.getByRole('button', { name: '다음 페이지' });
  const unscanned = (dialog) => dialog.getByText('이 페이지는 아직 스캔하지 않았습니다.');
  const text = (dialog) => dialog.getByTestId('page-ocr-text');
  const scan = (dialog) => dialog.getByRole('button', { name: '스캔하기' });
  const second = dialogFor(2);

  await open.click();
  await unscanned(second).waitFor();
  await page.screenshot({ animations: 'disabled', path: fileURLToPath(new URL(`${colorScheme}-ocr-unscanned-375.png`, output)) });
  assert.deepEqual(requests, [{ method: 'GET', pageIndex: 1 }]);
  await previous(second).click();
  const first = dialogFor(1);
  assert.equal((await text(first).innerText()).trim(), 'Toolbar fixture Page 1 of 3');
  assert.ok(await previous(first).isDisabled());
  assert.equal(await scan(first).count(), 0);
  await next(first).click();
  await unscanned(second).waitFor();

  const third = dialogFor(3);
  await next(second).click();
  await unscanned(third).waitFor();
  assert.ok(await next(third).isDisabled());
  assert.ok(requests.every(({ method }) => method === 'GET'));
  await previous(third).click();
  await scan(second).waitFor();

  const gate = Promise.withResolvers();
  await page.route((url) => url.pathname === ocrPath, async (route) => {
    if (route.request().method() === 'POST') await gate.promise;
    await route.continue();
  });
  const recognition = page.waitForResponse((response) => new URL(response.url()).pathname === ocrPath && response.request().method() === 'POST');
  try {
    await scan(second).click();
    await second.getByText('텍스트를 읽는 중…', { exact: true }).waitFor();
    await next(second).click();
    await unscanned(third).waitFor();
    await previous(third).click();
    await second.getByText('텍스트를 읽는 중…', { exact: true }).waitFor();
  } finally {
    gate.resolve();
  }
  const recognized = await recognition;
  assert.equal(recognized.status(), 200);
  assert.equal((await text(second).innerText()).trim(), 'Toolbar fixture Page 2 of 3');
  assert.deepEqual(requests.filter(({ method }) => method === 'POST'), [{ method: 'POST', pageIndex: 1 }]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ animations: 'disabled', path: fileURLToPath(new URL(`${colorScheme}-ocr-scanned-1440.png`, output)) });

  await next(second).click();
  await unscanned(third).waitFor();
  await third.getByRole('button', { name: '닫기' }).click();
  assert.equal(await viewerPageInput.inputValue(), '2');
  await open.click();
  assert.equal((await text(second).innerText()).trim(), 'Toolbar fixture Page 2 of 3');
  await second.getByRole('button', { name: '닫기' }).click();
  assert.equal(requests.filter(({ method }) => method === 'POST').length, 1);
  return { requests, recognizedPage: 2, status: recognized.status() };
}
