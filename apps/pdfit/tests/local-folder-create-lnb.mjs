import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const baseUrl = process.env.PDFIT_TEST_BASE_URL ?? 'http://127.0.0.1:15203';
const suffix = Date.now();
const firstName = `codex AI_ #연구 ${suffix}`;
const secondName = `codex AX 日本語 ${suffix}`;
const concurrentName = `codex concurrent ${suffix}`;
const mobileName = `codex 모바일 ${suffix}`;
const runDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date()).replaceAll('-', '');
const evidenceDir = path.resolve(process.env.PDFIT_TEST_RUN ?? `test/${runDate}/${suffix}_local-folder-create-lnb`);
const browser = await chromium.launch({ headless: true, channel: process.env.PDFIT_TEST_CHANNEL || undefined });
const folders = new Set();
const pageErrors = [];
const translationRequests = [];
const results = [];
const folderLabel = (page, name) => page.getByTestId('lnb-folder-row').getByText(name, { exact: true });
const folderPath = (name) => `/folder/${encodeURIComponent(name)}`;

async function addTranslationProbe(context) {
  context.on('page', (page) => page.on('pageerror', (error) => pageErrors.push(error.message)));
  await context.route('**/api/settings/ai-models/defaults', (route) =>
    route.fulfill({ json: { llmExplicit: true, llm: { serverId: 1, model: 'test-translator' } } }));
  await context.route('**/api/settings/translations', (route) => {
    translationRequests.push(route.request().postDataJSON());
    return route.fulfill({ json: { translations: ['Translated folder name'] } });
  });
}

async function removeFolder(name) {
  const response = await fetch(`${baseUrl}/api/folders/${encodeURIComponent(name)}`, { method: 'DELETE' });
  assert.equal(response.status, 200, `cleanup failed for ${name}`);
  folders.delete(name);
}

try {
  await mkdir(evidenceDir, { recursive: true });
  const context = await browser.newContext({ baseURL: baseUrl, locale: 'en-US', viewport: { width: 1440, height: 1000 } });
  await addTranslationProbe(context);
  const page = await context.newPage();
  const observer = await context.newPage();
  const observerEvents = observer.waitForResponse((response) => response.url().endsWith('/api/events') && response.ok());
  await observer.goto('/', { waitUntil: 'domcontentloaded' });
  await observer.getByTestId('lnb-folder-row').first().waitFor();
  await observerEvents;

  let holdLists = false;
  let createPosts = 0;
  const createGate = Promise.withResolvers();
  const listGate = Promise.withResolvers();
  await page.route('**/api/folders', async (route) => {
    if (route.request().method() === 'POST') {
      createPosts += 1;
      if (createPosts === 1) await createGate.promise;
      const response = await route.fetch();
      if (response.ok()) folders.add((await response.json()).name);
      await route.fulfill({ response });
    } else {
      if (holdLists) await listGate.promise;
      await route.continue();
    }
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.getByTestId('lnb-folder-row').first().waitFor();
  const createButton = page.getByTestId('create-folder-button');
  const section = page.getByTestId('lnb-folders-section');
  await section.click({ position: { x: 12, y: 12 } });
  assert.equal(await section.getAttribute('aria-expanded'), 'false');
  await createButton.click();
  const dialog = page.getByRole('dialog', { name: 'Create folder' });
  const nameInput = dialog.getByLabel('Folder name');
  const submit = dialog.getByRole('button', { name: 'Create', exact: true });
  assert.equal(await submit.isDisabled(), true);
  await nameInput.fill('   ');
  assert.equal(await submit.isDisabled(), true);
  await nameInput.fill('discarded');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(createPosts, 0);

  await createButton.click();
  await nameInput.fill(`  codex AI? #연구 ${suffix}  `);
  const post = page.waitForRequest((request) => request.url().endsWith('/api/folders') && request.method() === 'POST');
  await nameInput.press('Enter');
  assert.equal((await post).postDataJSON().name, firstName);
  await dialog.getByRole('button', { name: 'Creating...' }).waitFor();
  assert.equal(await nameInput.isDisabled(), true);
  assert.equal(new URL(page.url()).pathname, '/');
  assert.equal(await folderLabel(observer, firstName).count(), 0);
  results.push('Blank and cancel do not submit. Enter submits once and stays pending until the server responds.');

  holdLists = true;
  createGate.resolve();
  await page.waitForURL((url) => url.pathname === folderPath(firstName));
  const firstLabel = folderLabel(page, firstName);
  await firstLabel.waitFor();
  assert.equal(await section.getAttribute('aria-expanded'), 'true');
  assert.equal(await firstLabel.getAttribute('translate'), 'no');
  await page.getByTestId('lnb-folder-row').locator('[aria-current="page"]').getByText(firstName, { exact: true }).waitFor();
  const heading = page.getByRole('heading', { name: firstName, exact: true });
  assert.equal(await heading.getAttribute('translate'), 'no');
  await folderLabel(observer, firstName).waitFor();
  const listing = await page.request.get('/api/folders');
  assert.deepEqual((await listing.json()).filter((folder) => folder.name === firstName).map((folder) => folder.pdfCount), [0]);
  results.push('The selected empty folder is visible before any post-create listing returns. Another tab sees it over SSE.');
  await dialog.waitFor({ state: 'hidden' });
  await firstLabel.evaluate(async (node) => {
    const animations = node.closest('.MuiCollapse-root')?.getAnimations() ?? [];
    await Promise.allSettled(animations.map((animation) => animation.finished));
  });
  await page.waitForFunction((name) => [...document.querySelectorAll('[data-testid="lnb-folder-row"] [translate="no"]')].some((node) => {
    if (node.textContent !== name) return false;
    const row = node.closest('[data-testid="lnb-folder-row"]').getBoundingClientRect();
    return row.height > 0 && row.top >= 0 && row.bottom <= window.innerHeight;
  }), firstName, { timeout: 5_000 });
  await page.screenshot({ path: path.join(evidenceDir, 'lnb-after-create.png'), fullPage: true });
  holdLists = false;
  listGate.resolve();

  await createButton.click();
  await nameInput.fill(firstName);
  await submit.click();
  await dialog.getByText('Error: Folder already exists.', { exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, folderPath(firstName));
  assert.equal(await folderLabel(page, firstName).count(), 1);
  const beforeInvalid = createPosts;
  await nameInput.fill('a/b');
  await submit.click();
  await dialog.getByText('Enter a valid folder name.', { exact: true }).waitFor();
  assert.equal(createPosts, beforeInvalid);

  await nameInput.fill(secondName);
  await submit.click();
  await page.waitForURL((url) => url.pathname === folderPath(secondName));
  await folderLabel(page, secondName).waitFor();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await folderLabel(page, firstName).waitFor();
  await folderLabel(page, secondName).waitFor();
  results.push('The duplicate and invalid names keep the dialog open. Corrected input succeeds. Both rows persist on reload.');

  const duplicatePosts = await Promise.all([1, 2].map(() => page.request.post('/api/folders', { data: { name: concurrentName } })));
  if (duplicatePosts.some((response) => response.ok())) folders.add(concurrentName);
  assert.deepEqual(duplicatePosts.map((response) => response.status()).sort(), [200, 400]);
  await removeFolder(concurrentName);

  if (process.env.PDFIT_TEST_FIXTURE_PDF) {
    const fileName = 'Folder Audit.pdf';
    const data = new FormData();
    data.set('files', new Blob([await readFile(process.env.PDFIT_TEST_FIXTURE_PDF)], { type: 'application/pdf' }), fileName);
    const upload = await fetch(`${baseUrl}/api/folders/${encodeURIComponent(secondName)}/files`, { method: 'POST', body: data });
    assert.equal(upload.ok, true, await upload.text());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Move to another folder', exact: true }).click();
    const picker = page.getByTestId('folder-destination-list').getByRole('radio', { name: firstName, exact: true });
    await picker.click();
    assert.equal(await picker.getAttribute('aria-checked'), 'true');
    assert.equal(await picker.getByText(firstName, { exact: true }).evaluate((node) => node.closest('[translate]')?.translate), false);
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    const secondaryPage = await context.newPage();
    await secondaryPage.goto('/search?q=Folder%20Audit', { waitUntil: 'domcontentloaded' });
    const location = secondaryPage.getByTestId('pdf-folder-location')
      .and(secondaryPage.getByRole('button', { name: 'Folder location: ' + secondName, exact: true }));
    await location.waitFor();
    assert.equal(await location.getAttribute('translate'), 'no');
    await secondaryPage.goto(`/viewer/${encodeURIComponent(secondName)}/${encodeURIComponent(fileName)}`, { waitUntil: 'domcontentloaded' });
    const viewerFolder = secondaryPage.locator('[translate="no"]').getByText(secondName, { exact: true });
    await viewerFolder.waitFor();
    await secondaryPage.route('**/api/bookmarks', (route) => route.fulfill({
      json: [{
        id: 'folder-audit-clip', folder: secondName, filename: fileName, pageIndex: 0,
        rect: { x: 0, y: 0, width: 1, height: 1 }, borderColor: '#22c55e', fillColor: null,
        fillOpacity: 0, comment: null, imageMimeType: 'image/png',
        imageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }],
    }));
    await secondaryPage.goto('/bookmarks', { waitUntil: 'domcontentloaded' });
    await secondaryPage.getByRole('tab', { name: 'By book', exact: true }).click();
    const clipFolder = secondaryPage.getByRole('main').getByText(secondName, { exact: true });
    await clipFolder.waitFor();
    assert.equal(await clipFolder.getAttribute('translate'), 'no');
    await secondaryPage.close();
    results.push('The move picker, document list, viewer breadcrumb, and clip groups show the stored folder names.');
  }

  const korean = await browser.newContext({ baseURL: baseUrl, locale: 'ko-KR', viewport: { width: 414, height: 896 }, isMobile: true, hasTouch: true });
  await addTranslationProbe(korean);
  const mobile = await korean.newPage();
  await mobile.goto(folderPath(firstName), { waitUntil: 'domcontentloaded' });
  await mobile.getByRole('heading', { name: firstName, exact: true }).waitFor();
  assert.equal(await mobile.locator('html').getAttribute('lang'), 'ko');
  await mobile.getByRole('button', { name: '메뉴 열기' }).click();
  await folderLabel(mobile, firstName).waitFor();
  assert.equal(await folderLabel(mobile, firstName).getAttribute('translate'), 'no');
  await mobile.getByTestId('create-folder-button').click();
  await mobile.getByRole('dialog').getByRole('textbox', { name: '폴더 이름', exact: true }).fill(mobileName);
  const mobilePost = mobile.waitForResponse((response) => response.url().endsWith('/api/folders') && response.request().method() === 'POST');
  await mobile.getByRole('dialog').getByRole('button', { name: '만들기', exact: true }).click();
  const mobileSaved = await mobilePost;
  assert.equal(mobileSaved.ok(), true);
  folders.add(mobileName);
  await mobile.getByRole('heading', { name: mobileName, exact: true }).waitFor();
  await mobile.getByRole('button', { name: '메뉴 열기' }).click();
  await folderLabel(mobile, mobileName).waitFor();
  await removeFolder(mobileName);
  results.push('The Korean mobile menu keeps the saved name and lists folders created from the mobile drawer.');
  await korean.close();

  await removeFolder(firstName);
  await removeFolder(secondName);
  await folderLabel(observer, firstName).waitFor({ state: 'hidden' });
  await folderLabel(observer, secondName).waitFor({ state: 'hidden' });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(translationRequests, []);
  results.push('The observer tab reflects deletion. Zero page errors and zero display-translation requests.');
  const report = { baseUrl, evidenceDir, results, pageErrors, translationRequests };
  await writeFile(path.join(evidenceDir, 'result.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  try {
    for (const name of folders) await removeFolder(name);
  } finally {
    await browser.close();
  }
}
