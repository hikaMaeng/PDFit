import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const origin = process.env.PDFIT_TEST_BASE_URL ?? 'http://127.0.0.1:15203';
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const total = 40;
const records = Array.from({ length: total }, (_, index) => ({
  id: `test-clip-${index}`,
  folder: 'Fixture',
  filename: `Book-${index}.pdf`,
  pageIndex: index,
  rect: { x: 0, y: 0, width: 1, height: 1 },
  borderColor: '#22c55e',
  fillColor: null,
  fillOpacity: 0,
  comment: null,
  imageMimeType: 'image/png',
  imageUrl: png,
  createdAt: new Date(1_700_000_000_000 - index * 1000).toISOString(),
  updatedAt: new Date(1_700_000_000_000).toISOString(),
  ocr: index === 1 ? { status: 'pending', text: null, source: null, error: null, updatedAt: null } : null,
}));
const executablePath = process.env.PDFIT_TEST_CHROMIUM_PATH;
const browser = await chromium.launch({ headless: true, executablePath, channel: executablePath ? undefined : process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' });
  await context.addInitScript(() => {
    window.clipCommits = [];
    window.clipPhase = 'initial';
    let lastProps = new Map();
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      inject: () => 1,
      onCommitFiberUnmount() {},
      onCommitFiberRoot(_id, root) {
        const nextProps = new Map();
        const changed = [];
        const stack = [root.current];
        while (stack.length) {
          const fiber = stack.pop();
          const props = fiber.memoizedProps;
          if (props?.bookmark?.id?.startsWith('test-clip-') && props.onOpen && props.onDelete) {
            nextProps.set(props.bookmark.id, props);
            if ((fiber.flags & 1) && props !== lastProps.get(props.bookmark.id)) changed.push(props.bookmark.id);
          }
          if (fiber.sibling) stack.push(fiber.sibling);
          if (fiber.child) stack.push(fiber.child);
        }
        lastProps = nextProps;
        window.clipCommits.push({ phase: window.clipPhase, changed: [...new Set(changed)] });
      },
    };
  });

  let allReads = 0;
  let targetedReads = 0;
  let reportReady = false;
  await context.route((url) => url.origin === new URL(origin).origin && url.pathname.startsWith('/api/'), (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    assert.equal(request.method(), 'GET', `unexpected fixture request ${request.method()} ${pathname}`);
    if (pathname === '/api/folders/cache') return route.fulfill({ status: 404, json: {} });
    if (pathname === '/api/bookmarks') {
      allReads += 1;
      return route.fulfill({ json: records });
    }
    if (pathname === '/api/bookmarks/Fixture/Book-1.pdf') {
      targetedReads += 1;
      const record = reportReady ? { ...records[1], ocr: { ...records[1].ocr, status: 'done', text: 'reviewed', source: 'vision' } } : records[1];
      return route.fulfill({ json: [record] });
    }
    if (pathname === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
    if (pathname === '/api/tags/untagged-count') return route.fulfill({ json: { count: 0 } });
    return route.fulfill({ json: [] });
  });

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}/bookmarks`, { waitUntil: 'domcontentloaded' });
  const cards = page.getByTestId('bookmark-library-card');
  const pendingCard = cards.filter({ hasText: 'Book-1' }).filter({ has: page.locator('[data-ocr-status="pending"]') });
  await pendingCard.waitFor();
  assert.equal(await cards.count(), total);
  await page.waitForFunction(() => window.clipCommits.some((commit) => commit.changed.length === 40));
  const readsAfterMount = allReads;
  await page.evaluate(() => { window.clipPhase = 'preview'; });
  await cards.first().click();
  const preview = page.getByTestId('bookmark-preview-dialog');
  await preview.waitFor();

  const artifacts = process.env.PDFIT_EVIDENCE_DIR;
  if (artifacts) {
    await mkdir(artifacts, { recursive: true });
    await page.screenshot({ path: resolve(artifacts, 'clip-preview.png') });
  }
  await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'hidden' });
  await page.evaluate(() => { window.clipPhase = 'unchanged'; });
  await page.waitForResponse((response) => new URL(response.url()).pathname === '/api/bookmarks/Fixture/Book-1.pdf');
  await pendingCard.waitFor();
  const unchanged = await page.evaluate(() => window.clipCommits.filter(({ phase }) => phase === 'preview' || phase === 'unchanged').flatMap(({ changed }) => changed));
  assert.deepEqual(unchanged, []);
  assert.equal(allReads, readsAfterMount);

  reportReady = true;
  await page.evaluate(() => { window.clipPhase = 'complete'; });
  await cards.filter({ has: page.locator('[data-ocr-status="done"]') }).waitFor();
  const changed = await page.evaluate(() => window.clipCommits.filter(({ phase }) => phase === 'complete').flatMap(({ changed }) => changed));
  assert.deepEqual(changed, ['test-clip-1']);
  assert.deepEqual(errors, []);
  const result = { origin, total, allReads, targetedReads, unchanged, changed, errors };
  if (artifacts) await writeFile(resolve(artifacts, 'clip-gallery-summary.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
