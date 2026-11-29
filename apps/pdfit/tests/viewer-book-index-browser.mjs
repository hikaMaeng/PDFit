import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const { PDFIT_TEST_ORIGIN: origin, PDFIT_TEST_OUTPUT: output, HEADLESS_BROWSER_EXECUTABLE: executablePath } = process.env;
if (!origin || !output) throw new Error('Set PDFIT_TEST_ORIGIN and PDFIT_TEST_OUTPUT for a disposable IndexFixture library.');
const folder = process.env.PDFIT_TEST_FOLDER || 'IndexFixture';
const filename = 'index.pdf';
const second = 'second.pdf';
const viewer = (file) => `${origin}/viewer/${folder}/${file}`;
const api = (file) => `${origin}/api/book-index/${folder}/${file}`;
const read = async (file) => {
  const response = await fetch(api(file));
  assert.equal(response.status, 200);
  return (await response.json()).stored;
};
const write = (file, index, expectedRevision) => fetch(api(file), {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ index, expectedRevision }),
});
const ocr = [
  '찾아보기', 'ㅍ', '편향 1, 3    필터 2',
  '편향 ..... 3, 4,', '5', 'ㅎ', '합성곱', '2–3',
  '범위 밖 99', '제목만 남은 줄', '672 \\ 찾아보기',
].join('\n');

await mkdir(output, { recursive: true });
assert.equal((await fetch(`${origin}/health`)).status, 200);
assert.equal(await read(filename), null);
assert.equal(await read(second), null);
const browser = await chromium.launch({
  executablePath, headless: true,
  args: ['--enable-unsafe-webgpu'],
});
const context = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
const steps = [];
const record = (step) => { steps.push(step); console.log(`PASS ${step}`); };
const popup = page.getByRole('dialog', { name: '찾아보기', exact: true });
const trigger = page.getByTestId('viewer-index-open');
const action = (name) => popup.getByRole('button', { name, exact: true });
const field = (name) => popup.getByRole('textbox', { name, exact: true });
const termRow = (term) => popup.getByRole('listitem').filter({ has: page.getByText(term, { exact: true }) });
const pageNumber = page.getByRole('textbox', { name: '페이지 번호', exact: true });

async function pageIs(value) {
  await page.waitForFunction((number) => document.querySelector('[data-testid="viewer-page-indicator"] input')?.value === number, String(value));
  assert.equal(await pageNumber.inputValue(), String(value));
}

await context.tracing.start({ screenshots: true, snapshots: true });
try {
  await page.goto(viewer(filename));
  await trigger.click();
  await action('OCR 텍스트 붙여넣기').waitFor();
  assert.equal(await trigger.evaluate((button) => {
    const previous = button.closest('button')?.previousElementSibling;
    return previous?.id?.endsWith('-trigger') || previous?.getAttribute('data-testid') === 'viewer-outline-open';
  }), true);
  assert.equal(await popup.getAttribute('aria-modal'), 'false');
  await popup.getByTitle('찾아보기 창 이동').press('Escape');
  await popup.waitFor({ state: 'hidden' });
  assert.equal(await trigger.evaluate((button) => document.activeElement === button), true);
  await trigger.click();
  await action('OCR 텍스트 붙여넣기').click();
  await field('OCR 원문').fill(ocr);
  await action('정리하기').click();
  await popup.getByText('확인할 줄 1개', { exact: true }).click();
  await popup.getByText('제목만 남은 줄', { exact: true }).waitFor();
  const bias = termRow('편향');
  assert.equal(await bias.getByRole('button', { name: /^PDF / }).count(), 4);
  assert.equal(await termRow('합성곱').getByRole('button', { name: /^PDF / }).count(), 2);
  record('non-modal toolbar popup, OCR columns, merged duplicate references, wrapped ranges and review');

  const offset = field('책 1쪽에 해당하는 PDF 페이지');
  await offset.fill('9');
  assert.equal(await action('저장').isDisabled(), true);
  await offset.fill('3');
  await action('PDF 5쪽 (책 3쪽)').first().waitFor();
  assert.equal(await action('PDF 101쪽 (책 99쪽)').isDisabled(), true);
  await bias.getByRole('button', { name: '수정', exact: true }).click();
  await field('키워드').fill('편향 보정');
  await field('원래 책 페이지').fill('1, 4');
  await action('적용').click();
  await action('키워드 추가').click();
  await field('키워드').fill('새 키워드');
  await field('원래 책 페이지').fill('6');
  await action('적용').click();
  await termRow('필터').getByRole('button', { name: '수정', exact: true }).click();
  await action('삭제').click();
  assert.equal(await termRow('필터').count(), 0);
  await page.screenshot({ path: join(output, 'index-editor.png') });

  const rejectWrite = (route) => route.request().method() === 'PUT' ? route.fulfill({ status: 503, body: 'fixture' }) : route.continue();
  await page.route(api(filename), rejectWrite);
  await action('저장').click();
  await popup.getByRole('alert').filter({ hasText: '저장하지 못했습니다' }).waitFor();
  assert.equal(await offset.inputValue(), '3');
  await page.unroute(api(filename), rejectWrite);
  await action('저장').click();
  await offset.waitFor({ state: 'hidden' });
  await action('수정').waitFor();
  const stored = await read(filename);
  assert.equal(stored.index.firstPdfPage, 3);
  assert.deepEqual(stored.index.entries.find(({ term }) => term === '편향 보정').pages, [1, 4]);
  assert.equal(stored.index.entries.some(({ term }) => term === '필터'), false);
  record('live mapping, out-of-range reference, add/edit/remove and retry after failed save');

  await field('키워드 검색').fill('편향');
  assert.equal(await popup.getByRole('listitem').count(), 1);
  await action('PDF 3쪽 (책 1쪽)').click();
  await pageIs(3);
  await action('PDF 6쪽 (책 4쪽)').click();
  await pageIs(6);
  await page.getByRole('button', { name: '다음 페이지', exact: true }).click();
  await pageIs(7);
  assert.equal(await popup.isVisible(), true);
  await page.reload();
  await trigger.click();
  await action('PDF 6쪽 (책 4쪽)').waitFor();
  await page.screenshot({ path: join(output, 'index-view.png') });
  record('search, two independent page links, background toolbar interaction and persisted remapping after reload');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction((id) => {
    const toolbar = document.querySelector('[aria-label="viewer controls"]');
    const panel = document.getElementById(id);
    return toolbar && panel && panel.getBoundingClientRect().top >= toolbar.getBoundingClientRect().bottom;
  }, await trigger.getAttribute('aria-controls'));
  const bounds = await popup.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y + bounds.height <= 844);
  await page.screenshot({ path: join(output, 'index-mobile.png') });
  await page.goto(viewer(second));
  await trigger.click();
  await popup.getByText('이 책에 저장된 찾아보기가 없습니다.', { exact: true }).waitFor();
  const simultaneous = await Promise.all([write(second, stored.index, null), write(second, { ...stored.index, firstPdfPage: 1 }, null)]);
  assert.deepEqual(simultaneous.map((response) => response.status).sort(), [200, 409]);
  const invalid = await write(second, { firstPdfPage: 0, entries: [] }, null);
  assert.equal(invalid.status, 400);
  const secondIndex = await read(second);
  const renamed = 'moved-index.pdf';
  const rename = (oldName, newName) => fetch(`${origin}/api/folders/files/rename`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder, filename: oldName, newName }),
  });
  assert.equal((await rename(second, renamed)).status, 200);
  assert.deepEqual(await read(renamed), secondIndex);
  assert.equal(await read(second), null);
  assert.deepEqual(await read(filename), stored);
  record('mobile toolbar stays accessible, book isolation, competing writes, server validation and persistence after a rename');

  const labels = [...'#abcdefghijklmnopqrstuvwxyz가나다라마바사아자차카타파하'];
  const largeIndex = {
    firstPdfPage: 1,
    entries: [
      ...labels.map((label) => label === 'z'
        ? { term: `z ${'multi-line keyword '.repeat(8).trim()}`, pages: [1, 2, 3, 4, 5, 6, 7, 8] }
        : { term: `${label} index term`, pages: [1] }),
      ...Array.from({ length: 120 }, (_, index) => ({ term: `가중치 ${index}`, pages: [1] })),
      { term: '까다로운 항목', pages: [2] },
      { term: 'Álgebra', pages: [3] },
    ],
  };
  assert.equal((await write(renamed, largeIndex, secondIndex.revision)).status, 200);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(viewer(renamed));
  await trigger.click();
  const sections = popup.getByRole('navigation', { name: '찾아보기 구간' });
  const jump = (label) => sections.getByRole('button', { name: label, exact: true });
  await sections.waitFor();
  assert.equal(await sections.evaluate((nav) => nav.previousElementSibling?.tagName), 'HEADER');
  assert.deepEqual(await sections.getByRole('button').allTextContents(), labels);
  assert.equal(await jump('#').evaluate((button) => getComputedStyle(button).fontSize), '8px');
  assert.equal(await popup.getByRole('listitem').count(), largeIndex.entries.length);
  assert.equal(await action('더 보기').count(), 0);
  assert.equal(await popup.getByRole('region', { name: '가', exact: true }).getByText('까다로운 항목', { exact: true }).count(), 1);
  assert.equal(await popup.getByRole('region', { name: 'a', exact: true }).getByText('Álgebra', { exact: true }).count(), 1);

  async function checkJump(label, key) {
    const bar = await sections.boundingBox();
    if (key) await jump(label).press(key);
    else await jump(label).click();
    const heading = await popup.getByRole('heading', { name: label, exact: true }).boundingBox();
    const footer = await action('수정').boundingBox();
    assert.ok(bar && heading && footer && heading.y >= bar.y + bar.height && heading.y + heading.height < footer.y);
    const section = popup.getByRole('region', { name: label, exact: true });
    assert.equal(await section.evaluate((region) => region === document.activeElement), true);
    assert.deepEqual(await sections.boundingBox(), bar);
  }

  await pageIs(1);
  for (const label of ['#', 'a', 'z', '가', '하']) await checkJump(label, label === 'z' ? 'Enter' : undefined);
  await pageIs(1);
  await page.screenshot({ path: join(output, 'index-jump-desktop.png') });
  await field('키워드 검색').fill('까다로운');
  assert.equal(await jump('가').isEnabled(), true);
  assert.equal(await jump('하').isDisabled(), true);
  assert.equal(await popup.getByRole('listitem').count(), 1);
  await checkJump('가');
  await field('키워드 검색').fill('');
  await action('수정').click();
  assert.equal(await popup.getByRole('listitem').count(), largeIndex.entries.length);
  assert.equal(await action('더 보기').count(), 0);
  await action('취소').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await checkJump('z');
  await page.screenshot({ path: join(output, 'index-jump-mobile.png') });
  await popup.getByRole('region', { name: 'z', exact: true })
    .getByRole('button', { name: 'PDF 8쪽 (책 8쪽)', exact: true }).click();
  await pageIs(8);
  assert.deepEqual(pageErrors, []);
  record('fixed 8px section buttons on desktop and mobile, keyboard jump, search-aware targets and all 163 entries in view and edit');
} catch (error) {
  await page.screenshot({ path: join(output, 'failure.png') }).catch(() => undefined);
  throw error;
} finally {
  await context.tracing.stop({ path: join(output, 'trace.zip') });
  await writeFile(join(output, 'result.json'), JSON.stringify({ origin, steps, pageErrors }, null, 2));
  await browser.close();
}
