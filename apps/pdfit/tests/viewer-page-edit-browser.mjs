import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, PDFName, PDFString, rgb } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { chromium } from 'playwright';
import sharp from 'sharp';

const origin = process.env.PDFIT_TEST_ORIGIN ?? 'http://127.0.0.1:15203';
const output = process.env.PDFIT_TEST_OUTPUT;
assert.ok(output, 'Set PDFIT_TEST_OUTPUT to an evidence directory.');
await mkdir(output, { recursive: true });
const folder = `PageEditFixture-${randomUUID().slice(0, 8)}`;
const filename = 'pages.pdf';
const viewer = `${origin}/viewer/${folder}/${filename}?page=1`;
const filePath = `/api/folders/${folder}/files/${filename}`;
const file = origin + filePath;
const edit = `${file}/page-edit`;
const outline = `${origin}/api/outlines/${folder}/${filename}`;
const clips = `${origin}/api/bookmarks/${folder}/${filename}`;
const annotations = `${origin}/api/annotations`;
const indexUrl = `${origin}/api/book-index/${folder}/${filename}`;
const book = { folder, filename };
const ocr = `${origin}/api/ocr/page`;
const bookQuery = new URLSearchParams(book);
const comments = `${origin}/api/book-comments?${bookQuery}&id=${randomUUID()}`;
const annotationId = randomUUID();
const addedAnnotationId = randomUUID();
const image = await sharp({ create: { width: 72, height: 36, channels: 3, background: '#ffbd28' } })
  .composite([{ input: await sharp({ create: { width: 36, height: 36, channels: 3, background: '#105fdb' } }).png().toBuffer(), left: 36, top: 0 }])
  .png().toBuffer();
const steps = [];
const pageErrors = [];
const clipIds = [];
const record = (step) => { steps.push(step); console.log(`PASS ${step}`); };
const json = (method, body, revision) => ({ method, headers: { 'Content-Type': 'application/json',
  ...(revision && { 'X-Pdfit-Page-Revision': revision }) }, body: JSON.stringify(body) });

async function expectStatus(response, status) {
  assert.equal(response.status, status, response.status === status ? response.url : await response.text());
  return response;
}

async function pdfState() {
  const response = await expectStatus(await fetch(file, { cache: 'no-store' }), 200);
  const bytes = await response.arrayBuffer();
  const task = getDocument({ data: new Uint8Array(bytes.slice(0)), useSystemFonts: true });
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let index = 1; index <= pdf.numPages; index += 1) {
      const page = await pdf.getPage(index);
      const content = await page.getTextContent();
      pages.push({ rotation: page.rotate, text: content.items.map((item) => item.str).join('') });
    }
    const named = {};
    for (const key of ['first', 'second', 'third']) {
      const target = await pdf.getDestination(key);
      named[key] = target?.[0] ? (await pdf.getPageIndex(target[0])) + 1 : null;
    }
    return { pages, bytes, named, labels: await pdf.getPageLabels() };
  } finally {
    await task.destroy();
  }
}

function submitEdit(revision, operation, page, data) {
  const form = new FormData();
  Object.entries({ revision, operation, page: String(page) }).forEach(([key, value]) => form.set(key, value));
  if (data) form.set('image', new Blob([data], { type: 'image/png' }), 'test.png');
  return fetch(edit, { method: 'PATCH', body: form });
}

const group = (page, index) => page.getByRole('group', { name: `${index}페이지 편집`, exact: true });
const click = (container, name) => container.getByRole('button', { name, exact: true }).click();
const pageShell = (page, number) => page.locator(`[data-pdfgpu-page-shell="true"][data-page-index="${number - 1}"]`);
const ready = (page, pageCount) => page.getByRole('status', { name: 'viewer status' })
  .filter({ hasText: new RegExp(`Backend: webgpu.*Pages: \\d+ / ${pageCount}`) }).waitFor({ state: 'attached' });
async function browserSave(page, action, pageCount) {
  const response = page.waitForResponse((result) => result.url() === edit && result.request().method() === 'PATCH');
  const revision = response.then(async (saved) => saved.ok() ? (await saved.json()).revision : null);
  const read = page.waitForResponse(async (result) => result.url().startsWith(`${file}?pageEditRevision=`)
    && result.ok() && result.url().includes(`pageEditRevision=${await revision}`));
  void revision.catch(() => undefined);
  void read.catch(() => undefined);
  await action();
  const saved = await response;
  assert.equal(saved.status(), 200, await saved.text());
  await read;
  await ready(page, pageCount);
  return await revision;
}

await expectStatus(await fetch(`${origin}/health`), 200);
await expectStatus(await fetch(`${origin}/api/folders`, json('POST', { name: folder })), 200);
let browser;
try {
  const pdf = await PDFDocument.create();
  for (const [index, label] of ['First page', 'Second page', 'Third page'].entries()) {
    const page = pdf.addPage([360, 480]);
    page.drawText(label, { x: 30, y: 420, size: 20 });
    page.drawRectangle({ x: 30, y: 335, width: 90, height: 65, color: rgb(0.15, 0.35, (index + 1) / 4) });
  }
  pdf.catalog.set(PDFName.of('PageLabels'), pdf.context.obj({ Nums: [0, { P: PDFString.of('p-'), S: 'D' }] }));
  const [first, second, third] = pdf.getPages().map(({ ref }) => ref);
  pdf.catalog.set(PDFName.of('Dests'), pdf.context.obj({ first: [first, 'Fit'], second: [second, 'Fit'], third: [third, 'Fit'] }));
  const upload = new FormData();
  upload.set('files', new Blob([await pdf.save()], { type: 'application/pdf' }), filename);
  await expectStatus(await fetch(`${origin}/api/folders/${folder}/files`, { method: 'POST', body: upload }), 200);
  const initial = await (await fetch(edit)).json();
  await expectStatus(await fetch(indexUrl, json('PUT', { expectedRevision: null,
    index: { firstPdfPage: 1, entries: [{ term: 'fixture', pages: [1, 2, 3] }] } })), 200);
  const initialIndex = (await (await fetch(indexUrl)).json()).stored;
  const comment = { body: `Review [two](/viewer/${folder}/${filename}?page=2) and [three](/viewer/${folder}/${filename}?page=3)`, referencePages: [2, 3] };
  await expectStatus(await fetch(comments, json('POST', comment)), 201);
  const getComment = async () => (await (await fetch(comments)).json()).comments[0];
  const ocrPage = (pageIndex) => fetch(`${ocr}?${bookQuery}&pageIndex=${pageIndex}`);
  const scannedPages = async () => (await (await fetch(`${origin}/api/ocr/scan/pages?${bookQuery}`)).json()).pages;
  for (const [pageIndex, text] of ['First page', 'Manual correction on second page', 'Manual correction on third page'].entries()) {
    const recognized = await (await expectStatus(await fetch(ocr, json('POST', { ...book, pageIndex })), 200)).json();
    if (pageIndex > 0) await expectStatus(await fetch(ocr, json('PUT', { ...book, pageIndex, revision: recognized.revision, text })), 200);
  }
  const outlineEntries = [1, 2, 3].map((page) => ({ key: String(page - 1), title: `Section ${page}`, depth: 0, page }));
  await expectStatus(await fetch(outline, json('PUT', { entries: outlineEntries })), 200);
  const clip = { rect: { x: 20, y: 35, width: 200, height: 40 }, borderColor: '#ffbd28', imageMimeType: 'image/png', imageBase64: image.toString('base64') };
  for (const pageIndex of [1, 2]) {
    const response = await expectStatus(await fetch(clips, json('POST', { ...clip, pageIndex })), 201);
    clipIds.push((await response.json()).id);
  }
  const geometry = { start: { x: 24, y: 96 }, end: { x: 64, y: 106 } };
  const annotation = (id, pageIndex) => ({
    id, documentId: filePath, pageIndex, type: 'line', geometry,
    style: { color: '#ffbd28', strokeWidth: 2, opacity: 1, fillColor: null },
  });
  await expectStatus(await fetch(annotations, json('POST', annotation(annotationId, 1))), 201);
  const readAnnotations = async () => (await expectStatus(await fetch(`${annotations}?documentId=${encodeURIComponent(filePath)}`), 200)).json();
  const initialRange = await expectStatus(await fetch(`${file}?pageEditRevision=${initial.revision}`, { headers: { Range: 'bytes=0-4' } }), 206);
  assert.equal(await initialRange.text(), '%PDF-');

  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu'], headless: true });
  const context = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1300, height: 880 } });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    await page.goto(viewer);
    await ready(page, 3);
    await click(page, '두 페이지 보기');
    await click(page, '세로 높이 맞춤');
    await group(page, 2).waitFor();
    assert.equal(await group(page, 1).getByRole('button').count(), 5);
    const left = await pageShell(page, 1).boundingBox();
    const right = await pageShell(page, 2).boundingBox();
    const controls = await group(page, 1).boundingBox();
    assert.ok(controls.width <= 24 && controls.x >= left.x + left.width - 6);
    assert.ok(controls.x + controls.width <= right.x);
    assert.ok(Math.abs(controls.y + controls.height - (left.y + left.height)) < 2);
    assert.equal(Number(await group(page, 1).evaluate((el) => getComputedStyle(el).opacity)), 0.42);
    await page.screenshot({ path: path.join(output, 'spread-idle.png') });
    await group(page, 1).getByRole('button', { name: '페이지 삽입' }).hover();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('[role=group]')).some((el) =>
      el.getAttribute('aria-label') === '1페이지 편집' && getComputedStyle(el).opacity === '1'));
    await page.screenshot({ path: path.join(output, 'spread-hover.png') });
    record('Five compact controls align to the page bottom in a spread and fade on hover');

    let revision = await browserSave(page, () => click(group(page, 2), '시계 방향으로 회전'), 3);
    assert.deepEqual((await pdfState()).pages.map((item) => item.rotation), [0, 90, 0]);
    assert.deepEqual((await (await fetch(clips)).json())[0].rect, { x: 405, y: 20, width: 40, height: 200 });
    assert.deepEqual((await readAnnotations())[0].geometry, { start: { x: 384, y: 24 }, end: { x: 374, y: 64 } });
    assert.equal((await (await ocrPage(1)).json()).text, 'Manual correction on second page');
    assert.deepEqual(await scannedPages(), [0, 1, 2]);
    await group(page, 1).waitFor();
    await group(page, 2).waitFor();
    await expectStatus(await submitEdit(initial.revision, 'right', 2), 409);
    await expectStatus(await fetch(`${file}?pageEditRevision=${initial.revision}`), 409);
    const invalid = await expectStatus(await submitEdit(revision, 'replace', 2, Buffer.from('invalid image')), 422);
    assert.equal((await invalid.json()).code, 'image');
    assert.equal((await (await fetch(edit)).json()).revision, revision);
    await expectStatus(await fetch(annotations, json('POST', annotation(addedAnnotationId, 1), initial.revision)), 409);
    await expectStatus(await fetch(ocr, json('POST', { ...book, pageIndex: 1 }, initial.revision)), 409);
    await expectStatus(await fetch(comments, json('PATCH', comment, initial.revision)), 409);
    await expectStatus(await fetch(indexUrl, json('PUT', { expectedRevision: initialIndex.revision, index: initialIndex.index }, initial.revision)), 409);
    record('Rotation retained both geometry and OCR corrections, and rejected stale writes');
    revision = await browserSave(page, () => click(group(page, 2), '반시계 방향으로 회전'), 3);
    assert.equal((await pdfState()).pages[1].rotation, 0);
    assert.deepEqual((await (await fetch(clips)).json())[0].rect, clip.rect);
    assert.deepEqual((await readAnnotations())[0].geometry, geometry);
    revision = await browserSave(page, () => click(group(page, 2), '시계 방향으로 회전'), 3);

    await click(group(page, 2), '이미지로 교체');
    let dialog = page.getByRole('dialog', { name: '2페이지를 이미지로 교체' });
    await dialog.getByLabel('이미지 업로드').setInputFiles({ name: 'upload.png', mimeType: 'image/png', buffer: image });
    await dialog.getByRole('img', { name: 'upload.png' }).waitFor();
    await page.screenshot({ path: path.join(output, 'replacement-upload.png'), animations: 'disabled' });
    revision = await browserSave(page, () => click(dialog, '저장'), 3);
    let current = await pdfState();
    assert.deepEqual(current.pages, [
      { rotation: 0, text: 'First page' }, { rotation: 90, text: '' }, { rotation: 0, text: 'Third page' },
    ]);
    await writeFile(path.join(output, 'rotated-replacement.pdf'), Buffer.from(current.bytes));
    assert.deepEqual((await (await fetch(clips)).json()).map(({ id }) => id), [clipIds[1]]);
    assert.deepEqual(await readAnnotations(), []);
    await expectStatus(await ocrPage(1), 204);
    assert.deepEqual(await scannedPages(), [0, 2]);
    assert.equal((await (await ocrPage(2)).json()).text, 'Manual correction on third page');
    record('Replacement reset only the selected page OCR, clip and graphic annotation');

    await browserSave(page, () => click(group(page, 2), '반시계 방향으로 회전'), 3);
    assert.equal((await pdfState()).pages[1].rotation, 0);
    await click(group(page, 2), '이미지로 교체');
    dialog = page.getByRole('dialog', { name: '2페이지를 이미지로 교체' });
    await page.evaluate((list) => {
      Object.defineProperty(navigator.clipboard, 'read', {
        configurable: true,
        value: async () => [new ClipboardItem({ 'image/png': new Blob([new Uint8Array(list)], { type: 'image/png' }) })],
      });
    }, [...image]);
    await click(dialog, '이미지 붙여넣기');
    await dialog.getByRole('img', { name: 'clipboard.png' }).waitFor();
    await dialog.evaluate((element, list) => {
      const clipboard = new DataTransfer();
      clipboard.items.add(new File([new Uint8Array(list)], 'pasted.png', { type: 'image/png' }));
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }));
    }, [...image]);
    await dialog.getByRole('img', { name: 'pasted.png' }).waitFor();
    await page.screenshot({ path: path.join(output, 'replacement-paste.png'), animations: 'disabled' });
    revision = await browserSave(page, () => click(dialog, '저장'), 3);
    record('Counterclockwise rotation and the clipboard paste event saved to the same PDF path');

    const newClip = await expectStatus(await fetch(clips, json('POST', { ...clip, pageIndex: 1 }, revision)), 201);
    clipIds.push((await newClip.json()).id);
    await expectStatus(await fetch(annotations, json('POST', annotation(addedAnnotationId, 1), revision)), 201);
    const secondTab = await context.newPage();
    await secondTab.goto(viewer.replace('page=1', 'page=3'));
    await ready(secondTab, 3);
    await click(secondTab, '한 페이지 보기');
    const secondStatus = secondTab.getByRole('status', { name: 'viewer status' });
    await secondStatus.filter({ hasText: 'Pages: 3 / 3' }).waitFor({ state: 'attached' });
    const reload = secondTab.waitForResponse((response) => response.url().startsWith(`${file}?pageEditRevision=`) && response.ok());

    await click(group(page, 1), '페이지 삽입');
    dialog = page.getByRole('dialog', { name: '1페이지 앞뒤에 삽입' });
    await dialog.getByRole('combobox', { name: '삽입 위치' }).click();
    await page.getByRole('option', { name: '이 페이지 앞' }).click();
    await browserSave(page, () => click(dialog, '저장'), 4);
    await reload;
    await secondStatus.filter({ hasText: 'Pages: 4 / 4' }).waitFor({ state: 'attached' });
    await secondTab.close();
    current = await pdfState();
    assert.deepEqual(current.pages.map((item) => item.text), ['', 'First page', '', 'Third page']);
    assert.deepEqual((await (await fetch(outline)).json()).entries.map((item) => item.page), [2, 3, 4]);
    assert.deepEqual((await (await fetch(clips)).json()).map((item) => item.pageIndex), [2, 3]);
    assert.equal((await readAnnotations())[0].pageIndex, 2);
    assert.deepEqual(current.labels, ['', 'p-1', 'p-2', 'p-3']);
    assert.deepEqual(current.named, { first: 2, second: 3, third: 4 });
    assert.deepEqual((await (await fetch(indexUrl)).json()).stored.index.pageMap, [[1, 1]]);
    assert.deepEqual((await getComment()).referencePages, [3, 4]);
    assert.match((await getComment()).body, /\[three\].*page=4/);
    assert.deepEqual(await scannedPages(), [1, 3]);
    record('Insertion remapped the open second tab, OCR, bookmarks, outline, index, comments and native PDF destinations');

    await page.goto(viewer.replace('page=1', 'page=3'));
    await ready(page, 4);
    await click(group(page, 3), '페이지 삭제');
    dialog = page.getByRole('dialog', { name: '3페이지를 삭제할까요?' });
    await browserSave(page, () => click(dialog, '삭제'), 3);
    current = await pdfState();
    assert.deepEqual(current.pages.map((item) => item.text), ['', 'First page', 'Third page']);
    assert.deepEqual((await (await fetch(outline)).json()).entries.map((item) => item.page), [2, null, 3]);
    const clipsAfter = await (await fetch(clips)).json();
    assert.equal(clipsAfter.find((item) => item.id === clipIds[2]), undefined);
    assert.equal(clipsAfter.find((item) => item.id === clipIds[1]).pageIndex, 2);
    assert.deepEqual(await readAnnotations(), []);
    assert.deepEqual(current.labels, ['', 'p-1', 'p-3']);
    assert.deepEqual(current.named, { first: 2, second: null, third: 3 });
    assert.deepEqual((await (await fetch(indexUrl)).json()).stored.index.pageMap, [[1, 1], [2, null], [3, 0]]);
    assert.deepEqual((await getComment()).referencePages, [3]);
    assert.match((await getComment()).body, /\[two\]\(#pdfit-deleted-page\)/);
    assert.equal((await (await ocrPage(2)).json()).text, 'Manual correction on third page');
    record('Deletion removed target artifacts and disabled deleted destinations while retaining neighboring corrections');
  } catch (error) {
    await page.screenshot({ path: path.join(output, 'desktop-failure.png') }).catch(() => undefined);
    throw error;
  } finally {
    await context.tracing.stop({ path: path.join(output, 'desktop-trace.zip') });
    await context.close();
  }

  const touch = await browser.newContext({ locale: 'ko-KR', hasTouch: true, isMobile: true, viewport: { width: 900, height: 800 } });
  const touchPage = await touch.newPage();
  touchPage.on('pageerror', (error) => pageErrors.push(error.message));
  await touchPage.goto(viewer);
  await ready(touchPage, 3);
  await group(touchPage, 1).waitFor();
  assert.equal(Number(await group(touchPage, 1).evaluate((el) => getComputedStyle(el).opacity)), 0.42);
  await touchPage.screenshot({ path: path.join(output, 'touch-idle.png') });
  await group(touchPage, 1).getByRole('button', { name: '페이지 삽입' }).tap();
  const dialog = touchPage.getByRole('dialog', { name: '1페이지 앞뒤에 삽입' });
  await dialog.getByLabel('이미지 업로드').setInputFiles({ name: 'insert.png', mimeType: 'image/png', buffer: image });
  await browserSave(touchPage, () => dialog.getByRole('button', { name: '저장', exact: true }).tap(), 4);
  assert.equal((await pdfState()).pages.length, 4);
  record('An emulated touch tap activated the faded button and inserted an image page');
  await touch.close();
  assert.deepEqual(pageErrors, []);
} finally {
  await browser?.close();
  for (const id of [annotationId, addedAnnotationId]) await expectStatus(await fetch(`${annotations}/${id}`, { method: 'DELETE' }), 204);
  for (const id of clipIds) await expectStatus(await fetch(`${origin}/api/bookmarks/${id}`, { method: 'DELETE' }), 204);
  const cleanup = await fetch(`${origin}/api/folders/${folder}`, { method: 'DELETE' });
  if (!cleanup.ok) console.warn(`Fixture cleanup returned ${cleanup.status}. Check the folder ${folder}.`);
  await writeFile(path.join(output, 'result.json'), JSON.stringify({ origin, fixture: folder, steps, pageErrors }, null, 2));
}
