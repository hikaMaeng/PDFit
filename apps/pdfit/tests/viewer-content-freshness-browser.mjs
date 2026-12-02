import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { buildOutlinePdf } from '../../../packages/pdfit/tests/fixtures/outlinePdf.mjs';

const { PDFIT_TEST_ORIGIN: origin, PDFIT_TEST_ARTIFACT_DIR: artifacts } = process.env;
assert.ok(origin && artifacts, 'Set PDFIT_TEST_ORIGIN and PDFIT_TEST_ARTIFACT_DIR.');
await mkdir(artifacts, { recursive: true });
const folder = 'PopupFreshness';
const filename = 'Fresh.pdf';
const viewerUrl = `/viewer/${folder}/${filename}`;
const now = '2026-12-02T00:00:00.000Z';
const pdf = Buffer.from(buildOutlinePdf({ outline: true }));
const viewerState = { page: 1, scale: 1, viewMode: 'single', fitMode: 'page', scrollTop: 0, inverted: false };
const servedFile = { name: filename, size: pdf.length, modifiedAt: now };
const revision = randomUUID();
let comment = { id: randomUUID(), body: 'Original comment', createdAt: now, updatedAt: now };
const clip = {
  id: randomUUID(), folder, filename, pageIndex: 0, rect: { x: 8, y: 8, width: 20, height: 20 },
  borderColor: '#f59e0b', fillColor: null, fillOpacity: 0.25, comment: 'Example clip memo',
  imageMimeType: 'image/png', imageUrl: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  createdAt: now, updatedAt: now, ocr: { status: 'done', text: 'Original clip text', source: 'text-layer', updatedAt: now },
};
let entries = [{ key: '0', title: 'Original chapter', depth: 0, page: 1 }];
let stored = { index: { firstPdfPage: 1, entries: [{ term: 'Original keyword', pages: [1] }] }, revision: randomUUID() };
let tags = [];
let outlineReads = 0;
let searchReads = 0;
const checks = [];
const pageErrors = [];

const browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });
const context = await browser.newContext({ baseURL: origin, locale: 'en-US', viewport: { width: 1440, height: 960 } });
context.setDefaultTimeout(10_000);
await context.addInitScript(() => localStorage.setItem('pdfit.language', 'en'));
await context.route('**/api/**', (route) => {
  const url = new URL(route.request().url());
  const endpoint = decodeURIComponent(url.pathname);
  const method = route.request().method();
  const json = (value) => route.fulfill({ json: value });
  if (endpoint === `/api/folders/${folder}/files/${filename}`) {
    return route.fulfill({ body: pdf, contentType: 'application/pdf' });
  }
  if (endpoint === `/api/folders/${folder}/files`) return json([servedFile]);
  if (endpoint === '/api/folders' || endpoint === '/api/folders/refresh') {
    return json([{ name: folder, pdfCount: 1, color: '#3b82f6' }]);
  }
  if (endpoint.startsWith('/api/viewer-state/')) return json(viewerState);
  if (endpoint === `/api/folders/${folder}/files/${filename}/page-edit`) return json({ revision, pageCount: 3 });
  if (endpoint === `/api/bookmarks/${folder}/${filename}`) return json([clip]);
  if (endpoint === '/api/favorites' || endpoint === '/api/tag-folders' || endpoint === '/api/annotations'
      || endpoint.startsWith('/api/bookmarks')) return json([]);
  if (endpoint === '/api/tags/summary') return json(tags.map((name) => ({ name, count: 1, color: '#3574a0' })));
  if (endpoint === '/api/tags') return json(tags);
  if (endpoint.endsWith('/color') && method === 'PATCH') return json({ ok: true });
  if (endpoint.startsWith('/api/tags/folder/')) return json({ [filename]: tags });
  if (endpoint.startsWith('/api/tags/book/')) {
    if (method === 'POST') {
      tags = [...tags, route.request().postDataJSON().tag];
      return json({ ok: true });
    }
    return json(endpoint === `/api/tags/book/${folder}/${filename}` ? tags : []);
  }
  if (endpoint === '/api/book-comments') {
    if (method === 'PATCH') {
      const { body, referencePages } = route.request().postDataJSON();
      comment = { ...comment, body, referencePages };
      return json(comment);
    }
    return json({ comments: [comment], page: 1, total: 1 });
  }
  if (endpoint === '/api/book-comments/counts') return json(route.request().postDataJSON().books.map(() => 1));
  if (endpoint.startsWith('/api/book-index/')) {
    if (method === 'PUT') stored = { index: route.request().postDataJSON().index, revision: randomUUID() };
    return json({ stored });
  }
  if (endpoint.startsWith('/api/outlines/')) {
    if (method === 'PUT') {
      entries = route.request().postDataJSON().entries;
      return json({ entries });
    }
    outlineReads++;
    return json({ entries });
  }
  if (endpoint === '/api/search/book-content/outline') {
    searchReads++;
    return json({ hasMore: false, hits: entries.map(({ key, title, page }) => ({ id: key, folder, filename, page, snippet: title })) });
  }
  if (endpoint === '/api/search/book-content/clip-memo') {
    return json({ hasMore: false, hits: [{ id: clip.id, folder, filename, page: 1, snippet: clip.comment }] });
  }
  return method === 'GET' ? route.continue() : route.fulfill({ status: 204 });
});

const writer = await context.newPage();
const reader = await context.newPage();
for (const page of [writer, reader]) page.on('pageerror', (error) => pageErrors.push(error.message));
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const text = (scope, value) => scope.getByText(value, { exact: true });
const outline = (page) => dialog(page, 'Table of contents');
const outlineTitle = (page) => outline(page).getByRole('textbox', { name: 'Title', exact: true });
const comments = (page) => dialog(page, 'Comments');
const commentBody = (page) => comments(page).getByRole('textbox', { name: 'Comment text', exact: true });
const index = (page) => dialog(page, 'Index');
const saveOutline = async (title) => {
  await button(outline(writer), 'Edit outline').click();
  await outlineTitle(writer).fill(title);
  await button(outline(writer), 'Save').click();
  await text(outline(writer), title).waitFor();
};
const pass = (step) => { checks.push(step); console.log(`PASS ${step}`); };

await context.tracing.start({ screenshots: true, snapshots: true });
try {
  await Promise.all([writer.goto(viewerUrl), reader.goto(viewerUrl)]);
  for (const page of [writer, reader]) {
    await page.getByTestId('viewer-outline-open').click();
    await text(outline(page), 'Original chapter').waitFor();
  }
  await button(outline(reader), 'Edit outline').click();
  await outlineTitle(reader).fill('Reader outline draft');
  await saveOutline('First saved chapter');
  await outline(reader).getByRole('alert').filter({ hasText: 'The saved outline changed' }).waitFor();
  assert.equal(await outlineTitle(reader).inputValue(), 'Reader outline draft');
  assert.equal(await button(outline(reader), 'Save').isDisabled(), true);
  assert.equal(await button(outline(reader), 'Refresh').isDisabled(), true);
  await button(outline(reader), 'Cancel').click();
  await text(outline(reader), 'First saved chapter').waitFor();
  await button(outline(reader), 'Close').click();
  await saveOutline('Second saved chapter');
  await reader.getByTestId('viewer-outline-open').click();
  await text(outline(reader), 'Second saved chapter').waitFor();
  assert.equal(outlineReads, 4, 'Initial and invalidated outlines each read once.');
  entries = [{ ...entries[0], title: 'Manually refreshed chapter' }];
  await button(outline(reader), 'Refresh').click();
  await text(outline(reader), 'Manually refreshed chapter').waitFor();
  assert.equal(outlineReads, 5);
  await reader.screenshot({ path: path.join(artifacts, 'updated-outline.png') });
  await button(outline(reader), 'Close').click();
  pass('Outline survives hidden invalidation and preserves an active conflicting draft');

  await reader.getByTestId('viewer-search-open').click();
  const search = dialog(reader, 'Search this book');
  await search.getByRole('textbox', { name: 'Search term', exact: true }).fill('chapter');
  await text(search, 'Manually refreshed chapter').waitFor();
  await saveOutline('Third saved chapter');
  await text(search, 'Third saved chapter').waitFor();
  assert.equal(searchReads, 2, 'Active search revalidates once after a matching write.');
  entries = [{ ...entries[0], title: 'Manually refreshed search chapter' }];
  await button(search, 'Refresh').click();
  await text(search, 'Manually refreshed search chapter').waitFor();
  assert.equal(await search.getByRole('textbox', { name: 'Search term', exact: true }).inputValue(), 'chapter');
  await reader.screenshot({ path: path.join(artifacts, 'updated-search.png') });
  await button(search, 'Close').click();
  await button(outline(writer), 'Close').click();
  pass('Active outline search revalidates the unchanged query');

  for (const page of [writer, reader]) {
    await button(page, 'Comments').click();
    await text(comments(page), 'Original comment').waitFor();
    await button(comments(page), 'Edit').click();
  }
  await commentBody(reader).fill('Reader comment draft');
  assert.equal(await button(comments(reader), 'Refresh').isDisabled(), true);
  await commentBody(writer).fill('Updated comment');
  await button(comments(writer), 'Save').click();
  await text(comments(writer), 'Updated comment').waitFor();
  assert.equal(await commentBody(reader).inputValue(), 'Reader comment draft');
  await button(comments(reader), 'Cancel').click();
  await text(comments(reader), 'Updated comment').waitFor();
  comment = { ...comment, body: 'Refreshed comment' };
  await button(comments(reader), 'Refresh').click();
  await text(comments(reader), 'Refreshed comment').waitFor();
  await reader.screenshot({ path: path.join(artifacts, 'updated-comments.png') });
  for (const page of [writer, reader]) await button(comments(page), 'Close').click();
  pass('Comment edit reaches a second window after its draft is closed');

  for (const page of [writer, reader]) {
    await page.getByTestId('viewer-index-open').click();
    await text(index(page), 'Original keyword').waitFor();
  }
  await button(index(writer), 'Edit').click();
  assert.equal(await button(index(writer), 'Refresh').isDisabled(), true);
  await index(writer).getByRole('listitem').filter({ hasText: 'Original keyword' }).getByRole('button', { name: 'Edit', exact: true }).click();
  await index(writer).getByRole('textbox', { name: 'Keyword', exact: true }).fill('Updated keyword');
  await button(index(writer), 'Apply').click();
  await button(index(writer), 'Save').click();
  await text(index(reader), 'Updated keyword').waitFor();
  stored = { index: { firstPdfPage: 1, entries: [{ term: 'Refreshed keyword', pages: [2] }] }, revision: randomUUID() };
  await button(index(reader), 'Refresh').click();
  await text(index(reader), 'Refreshed keyword').waitFor();
  await reader.screenshot({ path: path.join(artifacts, 'updated-index.png') });
  pass('An open index updates after a peer saves');

  await button(index(reader), 'Close').click();
  await reader.getByTestId('viewer-search-open').click();
  await search.getByRole('tab', { name: 'Clip notes', exact: true }).click();
  await search.getByRole('textbox', { name: 'Search term', exact: true }).fill('memo');
  await text(search, 'Example clip memo').click();
  const detail = reader.getByTestId('bookmark-preview-dialog');
  const memo = detail.getByRole('textbox', { name: 'Memo' });
  await memo.fill('Keep the memo draft');
  clip.comment = 'Memo changed on the server';
  await button(detail, 'Refresh').click();
  await detail.locator('button[aria-label="Refresh"]:enabled').waitFor();
  assert.equal(await memo.inputValue(), 'Keep the memo draft');
  await button(detail, 'Reset').click();
  assert.equal(await memo.inputValue(), clip.comment);

  await detail.getByTestId('bookmark-preview-text').click();
  const clipOcr = reader.getByTestId('clip-text-pane');
  await text(clipOcr, 'Original clip text').waitFor();
  clip.ocr = { ...clip.ocr, text: 'Refreshed clip text' };
  await button(clipOcr, 'Refresh').click();
  await text(clipOcr, 'Refreshed clip text').waitFor();
  await clipOcr.getByTestId('clip-text-pane-close').click();
  await button(detail, 'Close').click();

  const gallery = reader.getByTestId('book-clips-dialog');
  clip.comment = 'Refreshed gallery memo';
  await button(gallery, 'Refresh').click();
  await text(gallery, clip.comment).waitFor();
  await reader.screenshot({ path: path.join(artifacts, 'updated-clips.png') });
  await button(gallery, 'Close').click();
  await button(search, 'Close').click();
  pass('Manual refresh reloads outline, search, comments, index and clip data without discarding drafts');

  await writer.goto(`/folder/${folder}`);
  const tagActions = writer.getByTestId('pdf-tag-actions').first();
  await button(tagActions, 'Manage tags').click();
  const addTag = writer.getByLabel('Add tag', { exact: true });
  await addTag.fill('peer-tag');
  await addTag.press('Enter');
  await text(reader, '#peer-tag').waitFor();
  await reader.screenshot({ path: path.join(artifacts, 'updated-tags.png') });
  pass('A library tag change updates the open viewer header');

  assert.deepEqual(pageErrors, []);
  await context.tracing.stop();
} catch (error) {
  await reader.screenshot({ path: path.join(artifacts, 'failed-reader.png') });
  await writer.screenshot({ path: path.join(artifacts, 'failed-writer.png') });
  await context.tracing.stop({ path: path.join(artifacts, 'failed-trace.zip') });
  throw error;
} finally {
  await writeFile(path.join(artifacts, 'results.json'), JSON.stringify({ origin, checks, pageErrors, outlineReads, searchReads }, null, 2));
  await browser.close();
}
