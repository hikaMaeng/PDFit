
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { bridgeOrigin, startFreeDriveFixture } from './free-drive-fixture.mjs';

const fixture = await startFreeDriveFixture(process.env.FREE_DRIVE_TEST_DATABASE_URL);
const base = 'http://127.0.0.1:' + fixture.port;
const output = resolve(process.argv[2] ?? 'test/20261202/free-drive');
await mkdir(output, { recursive: true });
const errors = [];
const browser = await chromium.launch({
  executablePath: process.env.HEADLESS_BROWSER_EXECUTABLE,
  channel: process.env.HEADLESS_BROWSER_EXECUTABLE ? undefined : 'chrome',
  args: ['--enable-unsafe-webgpu'],
});
try {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1200, height: 900 } });
  context.on('page', (page) => page.on('pageerror', (error) => errors.push(String(error))));
  await context.addInitScript(() => {
    if (window.location.protocol === 'http:') window.localStorage.setItem('pdfit.language', 'en');
  });
  await context.route(bridgeOrigin + '/api/free-drive/oauth/start?**', async (route) => {
    const id = new URL(route.request().url()).searchParams.get('id');
    const response = await fetch(base + '/test/authorize/' + id, { method: 'POST' });
    assert.equal(response.status, 204);
    await route.fulfill({ contentType: 'text/plain', body: 'Fixture Google consent completed' });
  });
  const page = await context.newPage();
  await page.goto(base);
  await page.getByRole('link', { name: 'Add Drive', exact: true }).click();
  await page.getByRole('heading', { name: 'Add Drive', exact: true }).waitFor();
  const connect = async (email) => {
    const [consent] = await Promise.all([
      context.waitForEvent('page'),
      page.getByRole('button', { name: 'Connect Google account' }).click(),
    ]);
    await consent.getByText('Fixture Google consent completed').waitFor();
    await page.getByRole('region', { name: email }).waitFor();
    await consent.close();
    return page.getByRole('region', { name: email });
  };

  const first = await connect('first@example.test');
  await first.getByLabel('Drive folder link or ID').fill('https://drive.google.com/drive/folders/one');
  await first.getByRole('button', { name: 'Add Drive folder', exact: true }).click();
  await first.getByRole('link', { name: 'Shared name', exact: true }).waitFor();

  await first.getByRole('button', { name: 'Browse Drive folders' }).click();
  const candidate = first.getByRole('listitem').filter({ hasText: 'Second folder' });
  await candidate.getByRole('button', { name: 'Add Drive folder', exact: true }).click();
  await first.getByRole('link', { name: 'Second folder', exact: true }).waitFor();
  const second = await connect('second@example.test');
  await second.getByLabel('Drive folder link or ID').fill('other');
  await second.getByRole('button', { name: 'Add Drive folder', exact: true }).click();
  await second.getByRole('link', { name: 'Shared name', exact: true }).waitFor();
  await page.screenshot({ path: resolve(output, 'registered-folders.png') });

  const folderUrl = await first.getByRole('link', { name: 'Shared name', exact: true }).getAttribute('href');
  await first.getByRole('link', { name: 'Shared name', exact: true }).click();
  await page.getByRole('link', { name: 'Nested', exact: true }).click();
  await page.getByRole('link', { name: 'Example.pdf', exact: true }).waitFor();
  fixture.addNestedPdf();
  await page.getByRole('main').getByRole('button', { name: 'Refresh folders', exact: true }).click();
  await page.getByRole('link', { name: 'Newly added.pdf', exact: true }).waitFor();

  const [reader] = await Promise.all([
    context.waitForEvent('page'), page.getByRole('link', { name: 'Example.pdf', exact: true }).click(),
  ]);
  await reader.getByRole('heading', { name: 'Example.pdf', exact: true }).waitFor();
  const canvas = reader.getByTestId('bookmark-capture-surface').locator('canvas').first();
  const unavailable = reader.getByRole('alert').filter({ hasText: 'PDF viewer requires WebGPU' });
  await canvas.or(unavailable).waitFor();
  const rendered = await canvas.isVisible();
  if (rendered) await reader.getByRole('status', { name: 'viewer status' }).filter({ hasText: /Backend: webgpu.*Pages: 1 \/ 1.*100%/ }).waitFor({ state: 'attached' });
  await reader.screenshot({ path: resolve(output, 'drive-reader.png') });
  const [download] = await Promise.all([
    reader.waitForEvent('download'), reader.getByRole('link', { name: 'Download document', exact: true }).click(),
  ]);
  assert.deepEqual(await readFile(await download.path()), fixture.bytes);
  assert.equal(download.suggestedFilename(), 'Example.pdf');

  const isolated = await browser.newContext({ locale: 'en-US' });
  await isolated.addInitScript(() => {
    if (window.location.protocol === 'http:') window.localStorage.setItem('pdfit.language', 'en');
  });
  const other = await isolated.newPage();
  await other.goto(base + folderUrl);
  await other.getByRole('alert').filter({ hasText: 'Drive request failed' }).waitFor();
  await isolated.close();

  await page.getByRole('link', { name: 'Add Drive', exact: true }).click();
  const shared = first.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Shared name', exact: true }) });
  await shared.getByRole('button', { name: 'Remove from PDFit' }).click();
  await first.getByRole('link', { name: 'Shared name', exact: true }).waitFor({ state: 'detached' });
  await second.getByRole('link', { name: 'Shared name', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await writeFile(resolve(output, 'result.json'), JSON.stringify({ url: base, rendered, pdfDownloadVerified: true, pageErrors: errors, result: 'passed' }, null, 2) + '\n');
  console.log('Browser Drive scenario passed at ' + base);
} finally {
  await browser.close();
  await fixture.close();
}
