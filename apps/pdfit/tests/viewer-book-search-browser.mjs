import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';

const { PDFIT_TEST_ORIGIN: origin, PDFIT_TEST_CONTAINER: container, PDFIT_TEST_CHROMIUM_PATH: executablePath } = process.env;
if (!origin || !container || !/^[a-z0-9-]+-pdfit-1$/.test(container) || container === 'pdfit-pdfit-1') {
  throw new Error('Set PDFIT_TEST_ORIGIN and PDFIT_TEST_CONTAINER for the disposable fixture.');
}
const output = path.resolve(process.env.PDFIT_TEST_OUTPUT ?? 'test/20261129/viewer-book-search');
const folder = 'SearchFixture';
const otherFolder = 'SearchDecoy';
const filename = 'Same.pdf';
const query = 'photon';
const params = new URLSearchParams({ folder, filename, q: query });
const clipPath = `/api/bookmarks/${folder}/${filename}`;
const ocrClip = '00000000-0000-4000-8000-000000000001';
const comment = '00000000-0000-4000-8000-000000000002';
const session = '00000000-0000-4000-8000-000000000003';
const turn = '00000000-0000-4000-8000-000000000004';
const viewer = `/viewer/${folder}/${filename}?page=1`;
const api = async (url, options) => {
  const response = await fetch(origin + url, options);
  assert.ok(response.ok, `${url} returned ${response.status}: ${response.ok ? '' : await response.text()}`);
  return response.json();
};
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const sql = (input) => {
  const result = spawnSync('docker', ['exec', '-i', container, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'books', '-d', 'books'],
    { input, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || String(result.error ?? 'psql failed'));
};

await mkdir(output, { recursive: true });
assert.equal((await fetch(origin + '/health')).status, 200);
const folders = await api('/api/folders/refresh', { method: 'POST' });
assert.deepEqual(folders.filter(({ pdfCount }) => pdfCount > 0).map(({ name }) => name).sort(), [otherFolder, folder]);
const storedClips = await api(clipPath);
const memo = storedClips.find((clip) => clip.comment === 'photon clip memo') ?? await api(clipPath, json('POST', {
  pageIndex: 3, rect: { x: 0, y: 0, width: 60, height: 60 },
  borderColor: '#333333', comment: 'photon clip memo', imageMimeType: 'image/png',
  imageBase64: (await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).png().toBuffer()).toString('base64'),
}));
assert.match(memo.id, /^[0-9a-f-]{36}$/i);
for (const name of [folder, otherFolder]) {
  await api(`/api/outlines/${name}/${filename}`, json('PUT', {
    entries: [{ key: '0', title: name === folder ? 'photon chapter' : 'photon decoy', page: 2, depth: 0 }],
  }));
}
sql(`
BEGIN;
INSERT INTO book_page_ocr_search (folder, filename, page_index, source_size, source_modified_at, body)
SELECT folder, filename, 2, size, modified_at, 'photon OCR ' || folder FROM books WHERE filename = '${filename}'
ON CONFLICT (folder, filename, page_index) DO UPDATE SET body = EXCLUDED.body;
INSERT INTO bookmarks (id, folder, filename, page_index, x, y, width, height, border_color, image_path, ocr_status, ocr_text)
SELECT '${ocrClip}', folder, filename, page_index, x, y, width, height, border_color, image_path, 'done', 'photon clip OCR'
FROM bookmarks WHERE id = '${memo.id}' ON CONFLICT (id) DO NOTHING;
INSERT INTO book_comments (id, folder, filename, body)
VALUES ('${comment}', '${folder}', '${filename}', '## photon reading comment'),
  ('00000000-0000-4000-8000-000000000005', '${otherFolder}', '${filename}', 'photon comment decoy')
ON CONFLICT (id) DO NOTHING;
INSERT INTO book_bot_sessions (id, folder, filename, title, turns)
VALUES ('${session}', '${folder}', '${filename}', 'Saved conversation',
  '[{"id":"${turn}","question":"What is a photon?","answer":"A photon carries light. Answerkeyword."},
    {"id":"00000000-0000-4000-8000-000000000007","question":"Another photon question","answer":"<tool_call> blockedword"}]'),
  ('00000000-0000-4000-8000-000000000006', '${otherFolder}', '${filename}', 'photon decoy', '[]')
ON CONFLICT (id) DO NOTHING;
COMMIT;`);

for (const scope of ['outline', 'page-ocr', 'clip-ocr', 'clip-memo', 'book-comment', 'bot-session']) {
  const result = await api(`/api/search/book-content/${scope}?${params}`);
  assert.equal(result.hits.length, 1, scope);
  assert.equal(result.hits[0].folder, folder);
  assert.equal(result.hits[0].filename, filename);
}
for (const [word, count] of [['saved conversation', 1], ['answerkeyword', 1], ['blockedword', 0]]) {
  const result = await api(`/api/search/book-content/bot-session?${new URLSearchParams({ folder, filename, q: word })}`);
  assert.equal(result.hits.length, count, word);
  if (count) assert.equal(result.hits[0].id, session);
}
assert.equal((await fetch(origin + '/api/search/book-content/outline?q=photon')).status, 400);
assert.equal((await fetch(origin + '/api/search/content/bot-session?q=photon')).status, 400);
const library = await api('/api/search/content/outline?q=photon');
assert.deepEqual(library.hits.map((hit) => hit.folder).sort(), [otherFolder, folder]);

const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-webgpu'] });
const report = { origin, viewer, browser: browser.version(), requests: [], errors: [], checks: [] };
const openSearch = (page) => page.getByRole('button', { name: '이 책에서 검색', exact: true });
const popup = (page) => page.getByRole('dialog', { name: '이 책에서 검색', exact: true });
const input = (page) => popup(page).getByRole('textbox', { name: '검색어' });
const screenshot = (page, name) => page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
const setLanguage = () => {
  if (location.protocol === 'http:') localStorage.setItem('pdfit.language', 'ko');
};
const pageIs = (page, number) => page.waitForFunction((value) =>
  document.querySelector('[data-testid="viewer-page-indicator"] input')?.value === value, String(number));

try {
  const desktop = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  await desktop.addInitScript(setLanguage);
  await desktop.tracing.start({ screenshots: true, snapshots: true });
  try {
    const page = await desktop.newPage();
    page.on('pageerror', (error) => report.errors.push(error.message));
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith('/api/search/')) {
        report.requests.push({ pathname: url.pathname, body: request.postDataJSON() ??
          Object.fromEntries(url.searchParams) });
      }
    });
    await page.goto(viewer);
    await openSearch(page).click();
    await input(page).waitFor();
    assert.equal(await page.getByTestId('viewer-search-open').evaluate((button) =>
      button.nextElementSibling?.getAttribute('data-testid') === 'viewer-outline-open'), true);
    assert.deepEqual(report.requests, []);
    await input(page).fill(query);
    await popup(page).getByRole('button', { name: /photon chapter/ }).waitFor();
    assert.deepEqual(report.requests.map(({ pathname }) => pathname), ['/api/search/book-content/outline']);
    await screenshot(page, '01-outline-results');
    await popup(page).getByRole('button', { name: /photon chapter/ }).click();
    await pageIs(page, 2);
    assert.equal(new URL(page.url()).pathname, viewer.split('?')[0]);
    await openSearch(page).click();
    await popup(page).getByRole('tab', { name: '페이지 OCR' }).click();
    await input(page).fill(query);
    await input(page).press('Enter');
    await popup(page).getByRole('button', { name: /photon OCR SearchFixture/ }).click();
    await pageIs(page, 3);
    report.checks.push('toolbar order, type-to-search, Enter, one active request, outline and OCR page jumps');

    await openSearch(page).click();
    await popup(page).getByRole('tab', { name: '클립 OCR' }).click();
    await input(page).fill(query);
    await popup(page).getByRole('tabpanel', { name: '클립 OCR' }).getByRole('button', { name: /photon clip/ }).click();
    await page.getByTestId('bookmark-preview-dialog').getByTestId('bookmark-preview-image').waitFor();
    await page.getByTestId('bookmark-preview-dialog').getByRole('button', { name: '닫기' }).click();
    await page.getByTestId('book-clips-dialog').getByRole('button', { name: '닫기' }).click();
    await popup(page).getByRole('tab', { name: '클립 메모' }).click();
    await popup(page).getByRole('tabpanel', { name: '클립 메모' }).getByRole('button', { name: /photon clip/ }).click();
    const clip = page.getByTestId('bookmark-preview-dialog');
    await clip.getByRole('textbox', { name: '메모' }).waitFor();
    assert.equal(await clip.getByRole('textbox', { name: '메모' }).inputValue(), 'photon clip memo');
    await clip.getByRole('button', { name: '닫기' }).click();
    await page.getByTestId('book-clips-dialog').getByRole('button', { name: '닫기' }).click();
    await popup(page).getByRole('tab', { name: '코멘트' }).click();
    await popup(page).getByRole('tabpanel', { name: '코멘트' }).getByRole('button', { name: /photon reading/ }).click();
    const comments = page.getByRole('dialog', { name: '코멘트', exact: true });
    await comments.getByRole('heading', { name: 'photon reading comment' }).waitFor();
    await screenshot(page, '02-comment-result');
    await comments.getByRole('button', { name: '닫기', exact: true }).click();
    await popup(page).getByRole('tab', { name: '의미 검색' }).click();
    await popup(page).getByText('AI 설정에서 기본 임베딩 모델을 선택하세요.').waitFor();
    assert.deepEqual(report.requests.at(-1), { pathname: '/api/search/semantic/book', body: { book: { folder, filename }, q: query } });
    report.checks.push('clip OCR and memo previews, exact comment popup, scoped semantic request without a model');

    await popup(page).getByRole('tab', { name: '봇 대화' }).click();
    await popup(page).getByRole('button', { name: /Saved conversation/ }).waitFor();
    await screenshot(page, '03-bot-results');
    await popup(page).getByRole('button', { name: /Saved conversation/ }).click();
    await popup(page).waitFor({ state: 'hidden' });
    const bot = page.getByRole('dialog', { name: 'Bot', exact: true });
    await bot.getByText('A photon carries light. Answerkeyword.').waitFor();
    assert.equal(await bot.getByText('blockedword', { exact: false }).count(), 0);
    await screenshot(page, '04-bot-session');
    assert.ok(report.requests.filter(({ pathname }) => pathname.includes('/book-content/')).every(({ body }) =>
      body.folder === folder && body.filename === filename && body.q === query));
    report.checks.push('match session title, question and answer once, hide control text, open exact conversation');
  } finally {
    await desktop.tracing.stop({ path: path.join(output, 'trace.zip') });
    await desktop.close();
  }

  const mobile = await browser.newPage({ baseURL: origin, viewport: { width: 390, height: 844 }, locale: 'ko-KR', isMobile: true, hasTouch: true });
  await mobile.addInitScript(setLanguage);
  mobile.on('pageerror', (error) => report.errors.push(error.message));
  await mobile.goto(viewer);
  await openSearch(mobile).click();
  await input(mobile).fill('nohit');
  await popup(mobile).getByText('일치하는 텍스트가 없습니다.').waitFor();
  await popup(mobile).getByRole('tab', { name: '봇 대화' }).click();
  await input(mobile).fill(query);
  await popup(mobile).getByRole('button', { name: /Saved conversation/ }).waitFor();
  await screenshot(mobile, '05-mobile-bot-results');
  await input(mobile).press('Escape');
  await popup(mobile).waitFor({ state: 'hidden' });
  await mobile.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'viewer-search-open');
  report.checks.push('390px tabs, empty result, Escape and focus restoration');
  assert.deepEqual(report.errors, []);
} finally {
  await writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
