import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { chromium, expect } from 'playwright/test';

const baseURL = process.env.PDFIT_TEST_BASE_URL ?? 'http://127.0.0.1:15203';
const evidence = path.resolve(process.env.PDFIT_TEST_RUN ?? 'test/20261202/local-subfolders');
const rootFolders = new Set();
const parent = `pdfit-test-${Date.now()}`;
const child = '하위 #자료';
const filename = 'Test book.pdf';
const folderUrl = (name) => `/folder/${encodeURIComponent(name)}`;
const folderApi = (name) => `/api/folders/${encodeURIComponent(name)}`;
const fileApi = (folder, file) => `${folderApi(folder)}/files/${encodeURIComponent(file)}`;
const rows = (page) => page.getByTestId('lnb-folder-row');
const row = (page, label) => rows(page).filter({ has: page.getByText(label, { exact: true }) });
const pageErrors = [];
const consoleErrors = [];
const checks = [];
await mkdir(evidence, { recursive: true });

const browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL || undefined });
const context = await browser.newContext({ baseURL, locale: 'en-US', viewport: { width: 1440, height: 1000 } });
await context.addInitScript(() => localStorage.setItem('pdfit.language', 'en'));
const page = await context.newPage();
const main = page.getByRole('main');
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });

async function ok(response) {
  assert.ok(response.ok(), `${response.url()} returned ${response.status()}: ${await response.text()}`);
  return response;
}

async function collapseTags() {
  const tags = page.getByTestId('lnb-tags-section');
  if (await tags.getAttribute('aria-expanded') !== 'true') return;
  await tags.click();
  await page.getByTestId('lnb-untagged-row').waitFor({ state: 'detached' });
}

async function checkIndent(parentName, childName) {
  await expect(row(page, parentName)).toHaveAttribute('data-depth', '0');
  await expect(row(page, childName)).toHaveAttribute('data-depth', '1');
  const parentBounds = await row(page, parentName).getByText(parentName, { exact: true }).boundingBox();
  const childBounds = await row(page, childName).getByText(childName, { exact: true }).boundingBox();
  assert.ok(parentBounds && childBounds && childBounds.x > parentBounds.x + 8 && childBounds.y > parentBounds.y);
}

try {
  const foldersBefore = await (await ok(await context.request.get('/api/folders'))).json();
  const libraryRoot = foldersBefore.find(({ isRoot }) => isRoot);
  assert.ok(libraryRoot);
  await page.goto(folderUrl(libraryRoot.name));
  await expect(main.getByTestId('folder-title-row')).toContainText(libraryRoot.name);
  await expect(main.getByRole('button', { name: 'Create folder', exact: true })).toHaveCount(0);
  await collapseTags();

  if (process.env.PDFIT_TEST_SEEDED_SUBFOLDERS === '1') {
    const indexed = new Map(foldersBefore.map(({ name, pdfCount }) => [name, pdfCount]));
    assert.equal(indexed.get('Seed parent'), 1);
    assert.equal(indexed.get('Seed parent/Seed child'), 1);
    assert.equal(indexed.get('Seed parent/Empty child'), 0);
    assert.equal(indexed.get('Second parent/Seed child'), 1);
    assert.equal([...indexed.keys()].some((name) => name.includes('Too deep')), false);
    const books = await (await ok(await context.request.get(`${folderApi('Second parent/Seed child')}/files`))).json();
    assert.deepEqual(books.map(({ name }) => name), ['Second child book.pdf']);
    await page.goto(folderUrl('Seed parent'));
    await expect(main.getByRole('list', { name: 'Folders' }).getByRole('link', { name: /Seed child/ })).toBeVisible();
    await expect(main.getByRole('list', { name: 'Folders' }).getByRole('link', { name: /Empty child/ })).toBeVisible();
    await expect(page.getByText('Deep-only book.pdf', { exact: true })).toHaveCount(0);
    const seedPath = 'Seed parent/Seed child';
    const seedFile = 'Child book.pdf';
    await expect.poll(async () => (await context.request.get(`${fileApi(seedPath, seedFile)}/thumbnail`)).status()).toBe(200);
    await ok(await context.request.get('/api/ocr/scan/pages?' + new URLSearchParams({ folder: seedPath, filename: seedFile })));
    checks.push('Disk scan indexes two folder levels, distinguishes same-named children, and serves nested thumbnails and OCR status.');
  }

  await ok(await context.request.post('/api/folders', { data: { name: parent } }));
  rootFolders.add(parent);
  await page.goto(folderUrl(parent));
  await collapseTags();
  await main.getByRole('button', { name: 'Create folder', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create folder' });
  await dialog.getByRole('textbox', { name: 'Folder name' }).fill(child);
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog).toBeHidden();
  const childLink = main.getByRole('list', { name: 'Folders' }).getByRole('link', { name: new RegExp(child) });
  await expect(childLink).toBeVisible();
  await checkIndent(parent, child);
  await row(page, child).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(evidence, 'parent.png') });
  await childLink.click();
  const fullChild = `${parent}/${child}`;
  await expect(page).toHaveURL(`${baseURL}${folderUrl(fullChild)}`);
  await expect(main.getByRole('heading', { name: child, exact: true })).toBeVisible();
  await expect(main.getByRole('link', { name: parent, exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Create folder', exact: true })).toHaveCount(0);
  await expect(row(page, child).locator('[aria-current="page"]')).toHaveCount(1);
  assert.equal((await context.request.post('/api/folders', { data: { name: 'Too deep', parent: fullChild } })).status(), 400);
  assert.equal((await context.request.get(`${folderApi(`${fullChild}/Too deep`)}/files`)).status(), 400);
  await page.screenshot({ path: path.join(evidence, 'child.png') });
  await main.getByRole('link', { name: parent, exact: true }).click();
  await expect(page).toHaveURL(`${baseURL}${folderUrl(parent)}`);
  await row(page, child).getByRole('button').filter({ hasText: child }).click();
  await expect(page).toHaveURL(`${baseURL}${folderUrl(fullChild)}`);
  checks.push('The parent lists the new child, the sidebar indents it, and the next level is rejected.');

  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('PDFit nested-folder test');
  const bytes = Buffer.from(await pdf.save());
  await ok(await context.request.post(`${folderApi(fullChild)}/files`, { multipart: {
    files: { name: filename, mimeType: 'application/pdf', buffer: bytes },
  } }));
  assert.deepEqual(await (await ok(await context.request.get(fileApi(fullChild, filename)))).body(), bytes);
  const progress = (folder, file) => `/api/progress/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`;
  await ok(await context.request.put(progress(fullChild, filename), { data: { page: 4 } }));
  await ok(await context.request.put(`/api/favorites/${encodeURIComponent(fullChild)}/${encodeURIComponent(filename)}`));
  const renamedChild = `${parent}/Renamed child`;
  await ok(await context.request.patch(folderApi(fullChild), { data: { newName: 'Renamed child' } }));
  assert.deepEqual((await (await ok(await context.request.get(progress(renamedChild, filename)))).json()), { page: 4 });
  const renamedParent = `${parent}-renamed`;
  await ok(await context.request.patch(folderApi(parent), { data: { newName: renamedParent } }));
  rootFolders.delete(parent);
  rootFolders.add(renamedParent);
  const current = `${renamedParent}/Renamed child`;
  assert.deepEqual(await (await ok(await context.request.get(fileApi(current, filename)))).body(), bytes);
  assert.deepEqual((await (await ok(await context.request.get(progress(current, filename)))).json()), { page: 4 });
  const favorites = await (await ok(await context.request.get('/api/favorites'))).json();
  assert.ok(favorites.some((entry) => entry.folder === current && entry.filename === filename));
  await page.goto(folderUrl(current));
  await expect(main.getByRole('heading', { name: 'Renamed child', exact: true })).toBeVisible();
  await expect(main.getByRole('link', { name: filename, exact: true })).toBeVisible();

  if (process.env.PDFIT_TEST_SEEDED_SUBFOLDERS === '1') {
    const movedName = 'Moved book.pdf';
    const destination = `${renamedParent}/Destination`;
    await ok(await context.request.post('/api/folders', { data: { name: 'Destination', parent: renamedParent } }));
    await ok(await context.request.patch('/api/folders/files/rename', { data: { folder: current, filename, newName: movedName } }));
    await expect.poll(async () => {
      const status = await (await ok(await context.request.get('/api/tasks/status'))).json();
      return status.details.libraryFileOperations.pending;
    }).toBe(0);
    await ok(await context.request.post('/api/folders/move', { data: { fromFolder: current, toFolder: destination, filename: movedName } }));
    assert.deepEqual(await (await ok(await context.request.get(fileApi(destination, movedName)))).body(), bytes);
    await expect.poll(async () => {
      const status = await (await ok(await context.request.get('/api/tasks/status'))).json();
      return status.details.libraryFileOperations.pending;
    }).toBe(0);
    await ok(await context.request.delete(fileApi(destination, movedName)));
    await expect.poll(async () => {
      const status = await (await ok(await context.request.get('/api/tasks/status'))).json();
      return status.details.libraryFileOperations.pending;
    }).toBe(0);
    checks.push('The background file worker renames, moves, and removes a nested PDF.');
  }
  checks.push('Nested PDFs open by path. Child and parent renames preserve file bytes, progress and favorites.');
  assert.deepEqual(pageErrors, []);
  await writeFile(path.join(evidence, 'result.json'), JSON.stringify({ baseURL, checks, pageErrors, consoleErrors }, null, 2) + '\n');
  console.log(JSON.stringify({ baseURL, checks, pageErrors, consoleErrors }));
} finally {
  try {
    for (const name of rootFolders) await ok(await context.request.delete(folderApi(name)));
  } finally {
    await browser.close();
  }
}
