import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { chromium } from 'playwright';
import sharp from 'sharp';

const origin = process.env.PDFIT_TEST_ORIGIN;
const output = process.env.PDFIT_TEST_ARTIFACT_DIR;
assert.ok(origin && output, 'Set PDFIT_TEST_ORIGIN and PDFIT_TEST_ARTIFACT_DIR.');
await mkdir(output, { recursive: true });

const id = randomUUID().slice(0, 8);
const source = `Cover path ${id}`;
const shelf = `${source} shelf`;
const renamedShelf = `${source} renamed shelf`;
const filename = '표지 시험.pdf';
const renamed = '새 파일 이름.pdf';
const folderPath = (folder) => `/api/folders/${encodeURIComponent(folder)}`;
const pagePath = (folder) => `/folder/${encodeURIComponent(folder)}`;
const filePath = (folder, file) => `${folderPath(folder)}/files/${encodeURIComponent(file)}`;
const folders = new Set();
const cover = await sharp({ create: { width: 240, height: 320, channels: 3, background: '#245e91' } })
  .composite([{ input: Buffer.from(`<svg width="240" height="320">
    <path d="M30 28H210V292H30Z M54 190H186 M54 216H186" fill="none" stroke="#d9eefe" stroke-width="2"/>
    <text x="120" y="148" fill="white" text-anchor="middle" font-size="35">PDFit</text>
  </svg>`) }]).png().toBuffer();
const pdf = await PDFDocument.create();
pdf.addPage().drawText('First page fixture', { x: 60, y: 660, color: rgb(0, 0, 0) });
const pdfBytes = await pdf.save();

const browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });
const context = await browser.newContext({ baseURL: origin, locale: 'ko-KR', viewport: { width: 1280, height: 820 }, serviceWorkers: 'block' });
const page = await context.newPage();
page.setDefaultTimeout(15_000);
const pageErrors = [];
const coverResponses = [];
const verified = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('response', (response) => {
  const url = new URL(response.url());
  if (url.pathname.endsWith('/thumbnail') && url.pathname.includes(encodeURIComponent(source))) {
    coverResponses.push({ path: decodeURIComponent(url.pathname), status: response.status() });
  }
});
await page.addInitScript(() => {
  localStorage.setItem('pdfit.language', 'ko');
  localStorage.setItem('pdfit.library.view', 'covers');
});

const dialog = page.getByRole('dialog');
const button = (name) => dialog.getByRole('button', { name, exact: true });
const card = (name) => page.getByTestId('pdf-cover-card').filter({ has: page.getByRole('link', { name, exact: true }) });
const shot = (name) => page.screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled' });

async function request(route, options) {
  const response = await context.request.fetch(route, options);
  assert.ok(response.ok(), `${options?.method ?? 'GET'} ${route} ${response.status()} ${await response.text()}`);
  return response;
}

async function createFolder(folder) {
  await request('/api/folders', { method: 'POST', data: { name: folder } });
  folders.add(folder);
}

async function uploadPdf(folder, name) {
  await request(`${folderPath(folder)}/files`, {
    method: 'POST', multipart: { files: { name, mimeType: 'application/pdf', buffer: Buffer.from(pdfBytes) } },
  });
}

async function applyCover(folder, file) {
  const params = new URLSearchParams({ folder, filename: file, source: 'upload', title: 'PDFit fixture' });
  await request(`/api/covers/image?${params}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, data: cover });
}

async function checkImage(folder, file, step, custom = true) {
  const image = card(file).locator('[data-testid="pdf-cover-thumbnail"][data-cover-state="ready"] img');
  const expected = `${filePath(folder, file)}/thumbnail`;
  await image.waitFor({ state: 'visible', timeout: 45_000 });
  await page.waitForFunction(({ expected, custom }) => [...document.querySelectorAll('[data-testid="pdf-cover-thumbnail"] img')].some((element) => {
    const url = new URL(element.currentSrc, location.href);
    return url.pathname === expected && url.searchParams.has('c') === custom && element.naturalWidth > 0;
  }), { expected, custom });
  const url = await image.evaluate(async (element) => { await element.decode(); return element.currentSrc; });
  const bytes = await (await request(url)).body();
  if (custom) assert.deepEqual(bytes, cover);
  else assert.notDeepEqual(bytes, cover);
  verified.push({ step, folder, file, custom });
  await shot(step);
}

async function chooseFileAction(file, action) {
  await card(file).getByRole('button', { name: '파일 작업', exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

async function expectGone(folder, file) {
  const response = await context.request.get(`${filePath(folder, file)}/thumbnail`, { maxRetries: 0 });
  assert.equal(response.status(), 404);
  const { overrides } = await (await request('/api/covers')).json();
  assert.equal(overrides.some((item) => item.folder === folder && item.filename === file), false);
}

try {
  await createFolder(source);
  await createFolder(shelf);
  await uploadPdf(source, filename);
  await applyCover(source, filename);
  await page.goto(pagePath(source));
  await checkImage(source, filename, '01-original');

  await chooseFileAction(filename, '파일 이름 바꾸기');
  await dialog.getByRole('textbox', { name: '파일 이름' }).fill(renamed);
  await button('저장').click();
  await checkImage(source, renamed, '02-file-renamed');

  await chooseFileAction(renamed, '다른 폴더로 이동');
  await dialog.getByRole('radio', { name: shelf, exact: true }).click();
  await button('이동').click();
  await card(renamed).waitFor({ state: 'hidden' });
  await page.goto(pagePath(shelf));
  await checkImage(shelf, renamed, '03-file-moved');

  await page.getByRole('button', { name: `${shelf} 폴더 이름 변경`, exact: true }).click();
  await dialog.getByTestId('rename-folder-input').getByRole('textbox').fill(renamedShelf);
  const folderRenamed = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().endsWith(folderPath(shelf)));
  await button('저장').click();
  assert.equal((await folderRenamed).status(), 200);
  folders.delete(shelf);
  folders.add(renamedShelf);
  await page.waitForURL(`**${pagePath(renamedShelf)}`);
  await checkImage(renamedShelf, renamed, '04-folder-renamed');
  await page.reload();
  await checkImage(renamedShelf, renamed, '05-reloaded');

  await chooseFileAction(renamed, '삭제');
  const fileDeleted = page.waitForResponse((response) => response.request().method() === 'DELETE' && response.url().endsWith(filePath(renamedShelf, renamed)));
  await button('삭제').click();
  assert.equal((await fileDeleted).status(), 200);
  await card(renamed).waitFor({ state: 'hidden' });
  await page.waitForFunction(async () => (await (await fetch('/api/tasks/status')).json()).details.libraryFileOperations?.pending === 0, undefined, { polling: 500 });
  await expectGone(renamedShelf, renamed);

  await uploadPdf(renamedShelf, renamed);
  await page.reload();
  await checkImage(renamedShelf, renamed, '06-file-recreated', false);
  await applyCover(renamedShelf, renamed);
  await checkImage(renamedShelf, renamed, '07-before-folder-delete');
  await page.getByRole('button', { name: `${renamedShelf} 폴더 삭제`, exact: true }).click();
  const folderDeleted = page.waitForResponse((response) => response.request().method() === 'DELETE' && response.url().endsWith(folderPath(renamedShelf)));
  await button('삭제').click();
  assert.equal((await folderDeleted).status(), 200);
  folders.delete(renamedShelf);
  await expectGone(renamedShelf, renamed);
  await createFolder(renamedShelf);
  await uploadPdf(renamedShelf, renamed);
  await page.goto(pagePath(renamedShelf));
  await checkImage(renamedShelf, renamed, '08-folder-recreated', false);

  assert.deepEqual(pageErrors, []);
  assert.equal(coverResponses.some(({ status }) => status >= 400), false, JSON.stringify(coverResponses));
  console.log('PASS: cover bytes and versions survived file rename, move, folder rename and reload. Recreated paths showed the first page.');
} catch (error) {
  await shot('failure').catch(() => undefined);
  throw error;
} finally {
  await writeFile(path.join(output, 'result.json'), `${JSON.stringify({ origin, verified, pageErrors, coverResponses }, null, 2)}\n`);
  for (const folder of folders) {
    const response = await context.request.delete(folderPath(folder));
    if (!response.ok()) console.error(`Fixture cleanup ${folder}: ${response.status()} ${await response.text()}`);
  }
  await browser.close();
}
