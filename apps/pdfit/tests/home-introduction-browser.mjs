import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const origin = process.env.PDFIT_TEST_ORIGIN ?? 'http://127.0.0.1:15203';
const evidence = process.env.PDFIT_EVIDENCE_DIR;
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL || undefined, headless: true });
const results = [];
const errors = [];

async function openHome({ width, height, language, mode, path = '/' }) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
  await context.addInitScript(({ language, mode }) => {
    localStorage.setItem('pdfit.language', language);
    localStorage.setItem('pdfit.color-mode', mode);
  }, { language, mode });
  await context.route('**/api/settings/translations', (route) =>
    route.fulfill({ json: { translations: route.request().postDataJSON().texts } }));
  await context.route('**/*', route => ['GET', 'HEAD', 'OPTIONS'].includes(route.request().method()) ? route.fallback() : route.abort());
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  assert.equal((await page.goto(new URL(path, origin).href, { waitUntil: 'domcontentloaded' }))?.status(), 200);
  const main = page.getByRole('main');
  await main.getByRole('heading', { level: 1 }).waitFor();
  return { context, page, main };
}

async function selectTab(main, name, feature) {
  const tab = main.getByRole('tab', { name, exact: true });
  await tab.click();
  const panel = main.getByRole('tabpanel', { name, exact: true });
  await panel.getByRole('heading', { name: feature, exact: true }).waitFor();
  assert.equal(await tab.getAttribute('aria-selected'), 'true');
  assert.equal(await main.getByRole('tabpanel').count(), 1);
  return panel;
}

async function checkLayout(main, expectedDirection) {
  const layout = await main.evaluate((element) => ({
    direction: getComputedStyle(element).direction,
    width: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  assert.equal(layout.direction, expectedDirection);
  assert.ok(layout.scrollWidth <= layout.width + 1, JSON.stringify(layout));
  return layout;
}

async function checkPreview(panel, animated = false) {
  const image = panel.getByRole('img');
  await image.scrollIntoViewIfNeeded();
  await image.evaluate(image => image.decode());
  const still = await image.getAttribute('src');
  assert.match(still, /\.webp$/);
  assert.ok(await image.getAttribute('alt'));
  if (animated) {
    await panel.getByRole('button', { name: '동작 GIF 보기' }).click();
    await image.evaluate(image => image.decode());
    assert.match(await image.getAttribute('src'), /\.gif$/);
    await panel.getByRole('button', { name: 'GIF 멈추기' }).click();
    assert.equal(await image.getAttribute('src'), still);
  }
}

async function goToFeature(page, main, linkName, targetPath, verifyDestination) {
  const link = main.getByRole('link', { name: linkName, exact: true });
  await link.click();
  await page.waitForURL(new URL(targetPath, origin).href);
  await verifyDestination();
  assert.equal(await link.count(), 0);
  await page.getByTestId('lnb-home-link').click();
  await page.waitForURL(new URL('/', origin).href);
  await main.getByRole('heading', { level: 1 }).waitFor();
}

async function screenshot(page, name, fullMain = false) {
  if (!evidence) return;
  const style = fullMain ? await page.addStyleTag({
    content: 'main, div:has(> main) { height: auto !important; overflow: visible !important; }',
  }) : null;
  await page.screenshot({ path: path.join(evidence, `${name}.png`), fullPage: fullMain, animations: 'disabled' });
  await style?.evaluate((element) => element.remove());
}

try {
  if (evidence) await mkdir(evidence, { recursive: true });
  const desktop = await openHome({ width: 1440, height: 1120, language: 'ko', mode: 'dark' });
  const { page, main } = desktop;
  await main.getByRole('heading', { level: 1, name: '정리하고 다시 찾는 PDF 서재' }).waitFor();
  await page.getByText('v' + version, { exact: true }).waitFor();
  await main.getByRole('heading', { name: '처음이라면' }).waitFor();
  const tablist = main.getByRole('tablist', { name: 'PDFit 기능 소개' });
  assert.deepEqual(await tablist.getByRole('tab').allTextContents(), ['서재 정리', '읽기·편집', '클립·메모', 'OCR·번역', '검색·AI', 'Google 드라이브']);
  const library = main.getByRole('tabpanel', { name: '서재 정리' });
  await library.getByRole('heading', { name: '제목 검색과 태그 인덱스' }).waitFor();
  await checkPreview(library);
  results.push({ locale: 'ko', mode: 'dark', layout: await checkLayout(main, 'ltr') });

  const response = await page.request.get(new URL('/api/folders', origin).href);
  assert.ok(response.ok());
  const folders = await response.json();
  const rootFolder = folders.find((folder) => folder.isRoot) ?? folders[0];
  assert.ok(rootFolder, 'Library must have a folder for the navigation check');
  const rootPath = `/folder/${encodeURIComponent(rootFolder.name)}`;
  const folderLink = main.getByRole('link', { name: '라이브러리 열기', exact: true });
  await page.waitForFunction((href) => Array.from(document.querySelectorAll('main a')).some((link) => link.getAttribute('href') === href), rootPath);
  assert.equal(await folderLink.getAttribute('href'), rootPath);
  await screenshot(page, 'desktop-dark');
  await goToFeature(page, main, '라이브러리 열기', rootPath, () => main.getByText(rootFolder.name, { exact: true }).first().waitFor());
  await goToFeature(page, main, '태그 인덱스 열기', '/tag-index', () => main.getByRole('heading', { level: 1, name: '인덱스' }).waitFor());
  await goToFeature(page, main, '미분류', '/untagged', () => main.getByTestId('untagged-title').waitFor());
  await goToFeature(page, main, '즐겨찾기', '/favorites', () => main.getByTestId('favorites-title').waitFor());
  const libraryTab = tablist.getByRole('tab', { name: '서재 정리' });
  await libraryTab.focus();
  await libraryTab.press('ArrowRight');
  await page.waitForURL(new URL('/?features=reading', origin).href);
  const reading = main.getByRole('tabpanel', { name: '읽기·편집' });
  await reading.getByRole('heading', { name: 'PDF 페이지 편집' }).waitFor();
  await checkPreview(reading, true);
  await checkPreview(await selectTab(main, '클립·메모', '형광펜과 주석'));
  await goToFeature(page, main, '클립 보기', '/bookmarks', () => main.getByRole('heading', { name: '마이클립' }).waitFor());
  await checkPreview(await selectTab(main, 'OCR·번역', '페이지 번역 저장'));
  await screenshot(page, 'desktop-ocr');
  await checkPreview(await selectTab(main, '검색·AI', '책을 보며 Bot에 질문'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await main.getByRole('tabpanel', { name: '검색·AI' }).getByRole('heading', { name: '책을 보며 Bot에 질문' }).waitFor();
  await screenshot(page, 'desktop-ai');
  await goToFeature(page, main, 'AI 서버 설정', '/settings', () => main.getByRole('heading', { name: '설정' }).waitFor());
  await checkPreview(await selectTab(main, 'Google 드라이브', '읽을 폴더 등록'), true);
  await screenshot(page, 'desktop-drive');
  await goToFeature(page, main, 'Drive 관리 열기', '/drive', () => main.getByRole('heading', { name: 'Drive 추가' }).waitFor());
  results.push({ tabs: 6, screenshots: 6, optInAnimations: 2, keyboardNavigation: true, directTabReload: true,
    routes: [rootPath, '/tag-index', '/untagged', '/favorites', '/bookmarks', '/settings', '/drive'] });
  await desktop.context.close();

  const mobile = await openHome({ width: 375, height: 850, language: 'ko', mode: 'light' });
  assert.equal(await mobile.page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor), 'rgb(248, 248, 248)');
  results.push({ locale: 'ko', mode: 'light', layout: await checkLayout(mobile.main, 'ltr') });
  await mobile.main.getByRole('link', { name: '라이브러리 열기', exact: true }).click({ trial: true });
  await screenshot(mobile.page, 'mobile-light', true);
  await selectTab(mobile.main, '검색·AI', '뜻으로 검색');
  await checkLayout(mobile.main, 'ltr');
  await screenshot(mobile.page, 'mobile-ai', true);
  await mobile.context.close();

  const rtl = await openHome({ width: 1280, height: 1120, language: 'ar', mode: 'dark', path: '/?features=ai' });
  await rtl.main.getByRole('tabpanel', { name: 'البحث والذكاء الاصطناعي' }).getByRole('heading', { name: 'اعثر على المقاطع واسأل Bot' }).waitFor();
  const rtlMain = await rtl.main.boundingBox();
  const rtlSidebarLink = await rtl.page.getByTestId('lnb-home-link').boundingBox();
  assert.ok(rtlSidebarLink.x >= rtlMain.x + rtlMain.width, 'RTL sidebar must stay to the right of the main region');
  await rtl.main.getByRole('link', { name: 'إعداد خوادم الذكاء الاصطناعي', exact: true }).click({ trial: true });
  results.push({ locale: 'ar', mode: 'dark', layout: await checkLayout(rtl.main, 'rtl'), sidebarOverlapsMain: false });
  await screenshot(rtl.page, 'desktop-arabic');
  await rtl.context.close();

  const english = await openHome({ width: 1024, height: 800, language: 'en', mode: 'light', path: '/?features=unknown' });
  await english.main.getByRole('heading', { level: 1, name: 'Your PDF library' }).waitFor();
  await english.main.getByRole('tabpanel', { name: 'Library' }).getByRole('heading', { name: 'Organize your library' }).waitFor();
  results.push({ locale: 'en', mode: 'light', layout: await checkLayout(english.main, 'ltr') });
  await english.context.close();
  assert.deepEqual(errors, []);
} finally {
  const report = { origin, chromium: browser.version(), results, pageErrors: errors };
  if (evidence) await writeFile(path.join(evidence, 'result.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
}
