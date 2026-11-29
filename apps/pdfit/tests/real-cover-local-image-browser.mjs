import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';

const origin = process.env.PDFIT_TEST_ORIGIN;
assert.ok(origin, 'Set PDFIT_TEST_ORIGIN to a standalone server with the isolated cover fixture.');
const evidence = process.env.PDFIT_TEST_ARTIFACT_DIR;
const folder = 'Cover Test';
const filename = 'Cover Fixture.pdf';
const imageUrl = 'https://image.yes24.com/goods/1/XL';
const fixtureImage = (color, format) => sharp({
  create: { width: 240, height: 320, channels: 3, background: color },
}).composite([{ input: Buffer.from(`<svg width="240" height="320">
  <path d="M25 175H215M25 198H180M25 221H150" stroke="#fff6" stroke-width="3"/>
  <path d="M25 40H215V151H25Z" fill="none" stroke="#fff9" stroke-width="2"/>
  <text x="120" y="105" font-size="21" font-family="sans-serif" text-anchor="middle" fill="white">Cover fixture</text>
</svg>`) }]).toFormat(format).toBuffer();
const first = await fixtureImage('#245e91', 'png');
const second = await fixtureImage('#805943', 'png');
const uploaded = await fixtureImage('#3c7157', 'webp');
const found = await fixtureImage('#85547f', 'jpeg');
const browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });
const context = await browser.newContext({
  locale: 'ko-KR',
  viewport: { width: 1200, height: 800 },
  serviceWorkers: 'block',
  permissions: ['clipboard-read', 'clipboard-write'],
});
const page = await context.newPage();
page.setDefaultTimeout(15000);
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
const shot = async (name) => {
  if (!evidence) return;
  await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: join(evidence, `${name}.png`), animations: 'disabled' });
};

await page.addInitScript(() => {
  localStorage.setItem('pdfit.language', 'ko');
  localStorage.setItem('pdfit.library.view', 'covers');
});
await page.route('**/api/covers/candidates?*', async (route) => {
  const params = new URL(route.request().url()).searchParams;
  const candidates = params.get('source') === 'YES24' && params.get('q') === '검색 결과'
    ? [{ imageUrl, source: 'YES24', title: '검색 표지', score: 1, pageUrl: 'https://www.yes24.com/product/goods/1' }]
    : [];
  await route.fulfill({ json: { candidates, failedSources: [] } });
});
await page.route('**/api/covers/preview?*', (route) => route.fulfill({ body: found, contentType: 'image/jpeg' }));

const dialog = page.getByRole('dialog', { name: '실제 책 표지로 바꾸기' });
const open = page.getByTestId('pdf-cover-real-cover');
const query = dialog.getByRole('textbox', { name: '책 제목' });
const candidate = (title, source) => dialog.getByRole('button', { name: `이 표지 사용: ${title} (${source})`, exact: true });
const firstPaste = candidate('붙여넣은 이미지 1', '클립보드');
const secondPaste = candidate('붙여넣은 이미지 2', '클립보드');
const uploadCard = candidate('로컬 표지.webp', '업로드한 파일');
const candidates = dialog.getByTestId('real-cover-candidate');
const thumbnail = page.getByTestId('pdf-cover-thumbnail').locator('img');
const record = async () => {
  const { overrides } = await (await page.request.get(`${origin}/api/covers`)).json();
  return overrides.find((item) => item.folder === folder && item.filename === filename);
};
const restore = async () => {
  const params = new URLSearchParams({ folder, filename });
  const response = await page.request.delete(`${origin}/api/covers?${params}`);
  assert.equal(response.status(), 200);
};
const pastePng = async (bytes) => {
  await page.evaluate(async (data) => {
    const binary = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    const image = new Blob([binary], { type: 'image/png' });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]);
  }, bytes.toString('base64'));
  await page.keyboard.press('Control+v');
};
const upload = async () => {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    dialog.getByRole('button', { name: '이미지 업로드' }).click(),
  ]);
  await chooser.setFiles({ name: '로컬 표지.webp', mimeType: 'image/webp', buffer: uploaded });
};
const choose = async (card, source, bytes) => {
  const [response] = await Promise.all([
    page.waitForResponse((reply) => new URL(reply.url()).pathname === '/api/covers/image' && reply.request().method() === 'PUT'),
    card.click(),
  ]);
  assert.equal(response.status(), 200);
  const saved = await response.json();
  assert.equal(saved.source, source);
  await dialog.waitFor({ state: 'hidden' });
  return checkThumbnail(saved.version, bytes, source === 'clipboard');
};
const checkThumbnail = async (version, bytes, comparePixels = false) => {
  const current = page.getByTestId('pdf-cover-thumbnail').locator(`img[src*="c=${version}"]`);
  await current.waitFor();
  const url = await current.evaluate((image) => image.src);
  const response = await page.request.get(url);
  assert.equal(response.status(), 200);
  const persisted = await response.body();
  if (comparePixels) {
    // Chrome may remove the opaque alpha channel when it writes a screenshot to the clipboard.
    const actualPixels = await sharp(persisted).removeAlpha().raw().toBuffer();
    const expectedPixels = await sharp(bytes).removeAlpha().raw().toBuffer();
    assert.ok(actualPixels.equals(expectedPixels), 'the cover should match the pasted screenshot');
  } else {
    assert.ok(persisted.equals(bytes), 'the cover should match the uploaded file');
  }
  await current.evaluate((image) => image.decode());
};

let changed = false;
try {
  assert.equal(await record(), undefined, 'The fixture should start without a cover override.');
  await page.goto(`${origin}/folder/${encodeURIComponent(folder)}`);
  await thumbnail.waitFor();
  await thumbnail.evaluate((image) => image.decode());
  const original = await thumbnail.evaluate((image) => image.src);

  await open.click();
  await dialog.getByText('표지를 찾지 못했습니다. 제목을 바꿔 다시 검색하세요.', { exact: true }).waitFor();
  await dialog.getByRole('heading').click();
  await pastePng(first);
  await firstPaste.locator('img').evaluate((image) => image.decode());
  await query.focus();
  await pastePng(second);
  await secondPaste.locator('img').evaluate((image) => image.decode());
  assert.equal(await query.inputValue(), 'Cover Fixture');
  await upload();
  await uploadCard.locator('img').evaluate((image) => image.decode());
  assert.equal(await candidates.count(), 3);
  assert.equal(await record(), undefined, 'Adding previews must leave the saved cover alone.');
  await shot('local-candidates');

  await query.focus();
  await page.evaluate(() => navigator.clipboard.writeText('검색 결과'));
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+v');
  assert.equal(await query.inputValue(), '검색 결과');
  await dialog.getByRole('button', { name: '표지 검색' }).click();
  await candidate('검색 표지', 'YES24').locator('img').evaluate((image) => image.decode());
  assert.equal(await candidates.count(), 4);
  await shot('mixed-candidates');

  changed = true;
  await choose(secondPaste, 'clipboard', second);
  await open.click();
  assert.equal(await candidates.count(), 0, 'Candidate drafts end when the dialog closes.');
  await upload();
  await choose(uploadCard, 'upload', uploaded);
  const current = await record();
  assert.equal(current.source, 'upload');
  await page.reload();
  await checkThumbnail(current.version, uploaded);
  await shot('uploaded-cover-after-reload');

  await open.click();
  await dialog.getByRole('button', { name: '첫 페이지 표지로 되돌리기' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction((src) => [...document.images].some((image) => image.src === src), original);
  assert.equal(await record(), undefined);
  changed = false;
  assert.deepEqual(pageErrors, []);
  console.log('PASS: two native image pastes, file chooser, text paste, mixed candidates, both apply paths, reload and restore.');
} catch (error) {
  await shot('failure');
  throw error;
} finally {
  try { if (changed) await restore(); } finally { await browser.close(); }
}
