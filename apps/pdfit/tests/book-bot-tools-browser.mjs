import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { createBookBotLibraryTools } from '../../../packages/pdfit/dist/server/book-bot/libraryTools.js';

const { PDFIT_TEST_ORIGIN: origin, PDFIT_TEST_CONTAINER: container, PDFIT_TEST_PROJECT: project, PDFIT_TEST_OUTPUT: output } = process.env;
assert.ok(origin && new URL(origin).hostname === '127.0.0.1' && new URL(origin).port !== '15203' && output);
assert.ok(/^pdfit-(?:bot-pages|viewer-bot-audit)-/.test(project ?? '') && container === `${project}-pdfit-1`);
assert.equal(spawnSync('docker', ['inspect', container, '--format', '{{index .Config.Labels "com.docker.compose.project"}}'],
  { encoding: 'utf8' }).stdout.trim(), project);

const book = { folder: 'Scan', filename: 'Parallel.pdf' };
const query = new URLSearchParams(book);
const turnsRoute = `/api/book-bot/turns?${query}`;
const outlineRoute = '/api/outlines/Scan/Parallel.pdf';
const indexRoute = '/api/book-index/Scan/Parallel.pdf';
const commentsRoute = `/api/book-comments?${query}&referencePage=2`;
const ocrRoute = `/api/ocr/page?${query}&pageIndex=1`;
const translationRoute = `/api/page-translation?${query}&page=2`;
const bookmarksRoute = '/api/bookmarks/Scan/Parallel.pdf';
const clipId = randomUUID();
const foreignClip = randomUUID();
const outline = [{ key: '0', title: 'Bot fixture chapter', depth: 0, page: 2 }];
const buildFromAllOcr = 'ocr스캔이 다 되어간다. 이를 기반으로 목차를 생성하고 적합한 페이지를 할당하라';
const indexFromOcr = '2,3 페이지의 ocr을 이용해서 인덱스를 구성해';
const indexMissingOcr = 'PDF 2,9쪽의 저장 OCR로 찾아보기를 만들어 줘';
const exceedToolLimit = 'Read eight fixture pages in one batch';

async function api(route, method = 'GET', body, status = 200) {
  const response = await fetch(origin + route, { method, signal: AbortSignal.timeout(55_000),
    headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const content = await response.text();
  assert.equal(response.status, status, content);
  return content && response.headers.get('Content-Type')?.includes('json') ? JSON.parse(content) : content;
}

const seed = spawnSync('docker', ['exec', '-i', container, 'psql', '-XAt', '-U', 'books', '-d', 'books', '-v', 'ON_ERROR_STOP=1'], {
  encoding: 'utf8', input: `DELETE FROM bookmarks WHERE image_path IN ('bot-tools-example.jpg', 'bot-tools-foreign.jpg');
  DELETE FROM book_indexes WHERE (folder, filename) = ('Scan', 'Parallel.pdf');
  INSERT INTO bookmarks (id, folder, filename, page_index, x, y, width, height, border_color, image_mime_type, image_path, comment, ocr_status, ocr_text, ocr_source)
  VALUES ('${clipId}', 'Scan', 'Parallel.pdf', 1, 1, 1, 20, 30, '#000', 'image/jpeg', 'bot-tools-example.jpg', 'Clip reader note', 'done', 'Clip OCR text', 'text-layer'),
         ('${foreignClip}', 'Scan', 'Other.pdf', 1, 1, 1, 20, 30, '#000', 'image/jpeg', 'bot-tools-foreign.jpg', 'Foreign note', 'done', 'Foreign OCR', 'text-layer');`,
});
assert.equal(seed.status, 0, seed.stderr);
const cached = await api('/api/ocr/page', 'POST', { ...book, pageIndex: 1 });
const initialOcr = cached.text;
assert.ok(initialOcr);
await api(outlineRoute, 'PUT', { entries: [{ ...outline[0], title: 'Original fixture chapter' }] });

const mockYes24Calls = [];
const yes24 = createBookBotLibraryTools({ lookupYes24: async (...input) => {
  mockYes24Calls.push(input);
  return { itemId: '12345', matchedTitle: 'Named title', categories: ['Category'], description: 'Fixture description', isbn: '9781234567890' };
} }, {}, book, 'Parallel', 'Find Named title, ISBN 9781234567890.', null);
assert.equal((await yes24.invoke('lookup_yes24_book', { title: 'Private OCR text' })).error, 'invalid_arguments');
assert.equal((await yes24.invoke('lookup_yes24_book', { title: 'Named title', isbn: '9781234567890' })).url, 'https://www.yes24.com/product/goods/12345');
assert.deepEqual(mockYes24Calls, [['Named title', { isbn: '9781234567890' }]]);

const steps = {
  'Import the printed index': [['book_index', { action: 'import_ocr', pdfPages: [2] }]],
  'Correct an index term': [['book_index', { action: 'edit', previousTerm: 'Alpha', term: 'Alpha revised', pages: [4, 7] }]],
  'Set printed page one': [['book_index', { action: 'set_first_page', firstPdfPage: 3 }]],
  'Read a page image': [['pdf_page', { action: 'image', page: 2 }]],
  'Rescan the page': [['pdf_page', { action: 'scan', page: 2 }]],
  'Read book data': [
    ['pdf_document', { action: 'inspect' }], ['book_clip', { action: 'list', page: 2 }], ['book_clip', { action: 'get', id: clipId }],
    ['book_clip', { action: 'get', id: foreignClip }], ['pdf_page', { action: 'ocr', page: 2 }], ['pdf_page', { action: 'ocr', page: 9 }],
  ],
  'Prepare a comment': [['book_comment', { action: 'create', page: 2, body: 'Comment written by the fixture Bot', attachPageImage: true }]],
  'Clip the image with a note and border': [['pdf_page', { action: 'image', page: 2 }], ['book_clip', {
    action: 'create', page: 2, rect: { x: 0.125, y: 0.125, width: 0.5, height: 0.25 }, borderColor: '#123abc', comment: 'Clip created by Bot',
  }]],
  'Translate and store page 2': [['page_translation', { action: 'save_new', page: 2, source: 'en', target: 'ko' }]],
  'Read page 2 translation': [['page_translation', { action: 'read_saved', page: 2 }]],
  'Prepare an outline edit': [['edit_book_outline', { entries: outline }]],
  'Align the outline from OCR': [['align_outline_pages_from_ocr', {}]],
  'Change the outline page': [['edit_book_outline', { entries: [{ ...outline[0], title: 'Page 2', page: 4 }] }]],
  'Rename the outline heading': [['edit_book_outline', { updates: [{ key: '0', title: 'Updated fixture title' }] }]],
  'Remove one outline heading': [['edit_book_outline', { removeKeys: ['3'] }]],
  'Reject a mixed outline deletion': [['edit_book_outline', { removeKeys: ['3', '99'] }]],
  'Number this chapter using OCR': [['number_outline_titles_from_ocr', { rootKey: '0' }]],
  'Regenerate the outline': [['regenerate_book_outline', {}]],
  'Build the outline from text': [['build_book_outline_from_text', { text: 'Chapter 8 Imported chapter\n8.1 Imported section' }]],
  'Build the outline from OCR page 2': [['build_book_outline_from_text', { pdfPages: [2] }]],
  'Reject an unknown outline key': [['edit_book_outline', { updates: [{ key: '99', title: 'Missing' }] }]],
  'Remove the outline': [['delete_book_outline', {}]],
  'Prepare an index edit': [['book_index', { action: 'edit', term: 'Bot fixture term', pages: [1, 3] }]],
  'Read the index': [['book_index', { action: 'read', term: 'fixture' }]],
  'Prepare an OCR edit': [['pdf_page', { action: 'ocr', page: 2 }], ['pdf_page', { action: 'edit', page: 2, text: 'Corrected fixture page' }]],
  'Prepare a stale OCR edit': [['pdf_page', { action: 'edit', page: 2, text: 'Stale fixture text' }]],
  'Prepare an invalid comment': [['book_comment', { action: 'create', page: 9999, body: 'Outside book' }]],
};
const results = new Map();
let imageParts;
let browserPage;
let pageImage;
let translationCalls = 0;
const scanReceipt = Promise.withResolvers();
const finishReaderTurn = Promise.withResolvers();
let ocrOutlineModelCalls = 0;
let ocrIndexModelCalls = 0;
let toolLimitRecoveryCalls = 0;
const upstream = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { messages, tools } = JSON.parse(Buffer.concat(chunks));
  const system = typeof messages?.[0]?.content === 'string' ? messages[0].content : '';
  const user = messages?.[1]?.content ?? '';
  const question = (Array.isArray(user) ? user[0]?.text ?? '' : user).split('\nLatest reader question\n').at(-1);
  if (question === buildFromAllOcr) ocrOutlineModelCalls++;
  const script = steps[question];
  const emit = (delta, finish_reason) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  res.setHeader('Content-Type', 'text/event-stream');
  if (question === indexFromOcr || question === indexMissingOcr) {
    ocrIndexModelCalls++;
    res.end(emit({ content: '<tool_call>\n<function=pdf_page>\n</function>\n</tool_call>' }, 'stop') + 'data: [DONE]\n\n');
    return;
  }
  if (system.startsWith('Translate the complete source text')) {
    assert.match(user, /Alpha 2, 3/);
    translationCalls++;
    res.end(emit({ content: '번역 검증 문장' }, 'stop') + 'data: [DONE]\n\n');
    return;
  }
  const seen = (messages ?? []).filter(({ role }) => role === 'tool').map(({ content }) => JSON.parse(content));
  if (question === exceedToolLimit) {
    if (tools) {
      const calls = Array.from({ length: 8 }, (_, index) => ({ index, id: `limit-${index}`, type: 'function',
        function: { name: 'pdf_page', arguments: JSON.stringify({ action: 'ocr', page: index + 1 }) } }));
      res.end(emit({ tool_calls: calls }, 'tool_calls') + 'data: [DONE]\n\n');
      return;
    }
    if (seen.length) {
      res.end(emit({ content: 'This text must stay hidden. <tool_' }, null) +
        emit({ content: 'call><function=pdf_page>' }, 'stop') + 'data: [DONE]\n\n');
      return;
    }
    toolLimitRecoveryCalls++;
    assert.deepEqual(messages.map(({ role }) => role), ['system', 'user']);
    assert.match(user, /"name":"pdf_page"/);
    assert.match(user, /"error":"tool_limit"/);
  }
  if (script?.[seen.length]) {
    const [name, args] = script[seen.length];
    assert.ok(tools.some(({ function: definition }) => definition.name === name));
    assert.ok(tools.length <= 19);
    if (name === 'book_clip' && args.action === 'create') assert.ok(messages.at(-1).content[1].image_url.url);
    if (name === 'number_outline_titles_from_ocr') {
      assert.match(messages[0].content, /use align_outline_pages_from_ocr only when asked to find destinations in saved OCR/);
      assert.match(messages[0].content, /look up its key in book\.outline and pass rootKey/);
    }
    res.end(emit({ tool_calls: [{ index: 0, id: `call-${seen.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls') + 'data: [DONE]\n\n');
    return;
  }
  if (script) results.set(question, seen);
  if (question === 'Read a page image') {
    const image = messages.at(-1).content[1].image_url.url;
    pageImage = await sharp(Buffer.from(image.split(',')[1], 'base64')).metadata();
  }
  if (question === 'Rescan the page') {
    scanReceipt.resolve(seen[0]);
    await finishReaderTurn.promise;
  }
  if (question === 'Prepare a stale OCR edit' && seen.length) {
    const latest = await api(ocrRoute);
    await api('/api/ocr/page', 'PUT', { ...book, pageIndex: 1, revision: latest.revision, text: 'Changed in manual editor' });
  }
  if (question === 'Prepare a comment') browserPage = JSON.parse(user.split('\n')[1]).book.currentPage;
  if (Array.isArray(user)) imageParts = user;
  const reply = Array.isArray(user) ? 'Image received by fixture model.' : question === 'Show a bookstore link'
    ? '[YES24 fixture](https://www.yes24.com/product/goods/12345)' : `Fixture reply for ${question}.`;
  const title = system.includes('Start with exactly one line') ? 'TITLE: Fixture tools\n' : '';
  res.end(emit({ content: title + reply }, 'stop') + 'data: [DONE]\n\n');
});
upstream.listen(0, '0.0.0.0');
await once(upstream, 'listening');
let serverId;
let browser;
let traceContext;
try {
  assert.deepEqual(await api('/api/settings/ai-servers'), []);
  const { id } = await api('/api/settings/ai-servers', 'POST', { name: 'Book Bot tools fixture',
    url: `http://host.docker.internal:${upstream.address().port}/v1`, models: { llm: 'qwen36-35b' }, botContextTokens: 16_384 }, 201);
  serverId = id;
  const ask = async (question, extra = {}, status = 200) => {
    const turnId = randomUUID();
    const result = await api(turnsRoute, 'POST', { sessionId: null, turnId, revision: 0, question, ...extra }, status);
    return { turnId, turn: result?.session?.turns[0] };
  };
  const apply = (turnId, status = 204) => api(`/api/book-bot/edits?${query}`, 'POST', { sessionId: turnId, turnId }, status);

  await ask('Read book data');
  const [pdf, clips, clip, foreign, pageOcr, missing] = results.get('Read book data');
  assert.match(pdf.path, /\/app\/data\/books\/Scan\/Parallel\.pdf$/);
  assert.ok(pdf.sizeBytes > 0);
  assert.equal(pdf.pageCount, 40);
  assert.deepEqual(pdf.firstPage, { widthPoints: 300, heightPoints: 400 });
  assert.ok(pdf.sampledPages.length === 5 && pdf.sampledPages.every(({ content }) => content === 'visible-text'));
  assert.ok(clips.clips.some(({ id, page, ocrStatus, hasComment }) => id === clipId && page === 2 && ocrStatus === 'done' && hasComment));
  assert.equal(clip.ocr.text, 'Clip OCR text');
  assert.equal(clip.comment.text, 'Clip reader note');
  assert.equal(foreign.error, 'clip_not_found');
  assert.equal(pageOcr.text, initialOcr);
  assert.equal(missing.status, 'no_saved_ocr');

  const proposal = await ask('Prepare an outline edit');
  assert.equal(proposal.turn.edit.applied, true);
  assert.deepEqual((await api(outlineRoute)).entries, outline);
  await ask('Reject an unknown outline key');
  assert.equal(results.get('Reject an unknown outline key')[0].error, 'invalid_arguments');
  assert.deepEqual((await api(outlineRoute)).entries, outline);
  assert.doesNotMatch(JSON.stringify(proposal), /fileRevision|preparedEdit|expected/);
  await Promise.all([apply(proposal.turnId), apply(proposal.turnId)]);
  assert.deepEqual((await api(outlineRoute)).entries, outline);
  const editedIndex = await ask('Prepare an index edit');
  assert.deepEqual(editedIndex.turn.edit.change.pages, [1, 3]);
  assert.equal(editedIndex.turn.edit.applied, true);
  assert.ok((await api(indexRoute)).stored.index.entries.some(({ term }) => term === 'Bot fixture term'));
  await ask('Read the index');
  assert.deepEqual(results.get('Read the index')[0].entries[0], { term: 'Bot fixture term', pages: [1, 3] });
  const editedOcr = await ask('Prepare an OCR edit');
  assert.equal(editedOcr.turn.edit.applied, true);
  assert.equal((await api(ocrRoute)).text, 'Corrected fixture page');
  await ask('Prepare a stale OCR edit', {}, 409);
  assert.equal((await api(ocrRoute)).text, 'Changed in manual editor');
  const edited = await api(ocrRoute);
  await api('/api/ocr/page', 'PUT', { ...book, pageIndex: 1, revision: edited.revision, text: 'Alpha 2, 3\nBeta 5' });
  assert.equal((await ask('Import the printed index')).turn.edit.applied, true);
  assert.equal(results.get('Import the printed index')[0].parsedTerms, 2);
  assert.equal((await ask('Correct an index term')).turn.edit.applied, true);
  assert.equal((await ask('Set printed page one')).turn.edit.applied, true);
  const index = (await api(indexRoute)).stored.index;
  assert.equal(index.firstPdfPage, 3);
  assert.ok(index.entries.some(e => e.term === 'Bot fixture term'));
  assert.ok(index.entries.some(e => e.term === 'Beta' && e.pages.join() === '5'));
  assert.ok(index.entries.some(e => e.term === 'Alpha revised' && e.pages.join() === '4,7'));
  assert.ok(!index.entries.some(e => e.term === 'Alpha'));
  const rendered = await ask('Read a page image');
  assert.deepEqual([pageImage.format, pageImage.width, pageImage.height], ['jpeg', 960, 1280]);
  assert.doesNotMatch(JSON.stringify(rendered), /base64/);
  const createdClip = await ask('Clip the image with a note and border');
  assert.equal(createdClip.turn.edit.applied, true);
  const clipRecord = (await api(bookmarksRoute)).find(({ id }) => id === createdClip.turnId);
  assert.deepEqual(clipRecord.rect, { x: 37.5, y: 50, width: 150, height: 100 });
  assert.equal(clipRecord.borderColor, '#123abc');
  assert.equal(clipRecord.comment, 'Clip created by Bot');
  const cropResponse = await fetch(origin + clipRecord.imageUrl);
  assert.equal(cropResponse.status, 200);
  const crop = await sharp(Buffer.from(await cropResponse.arrayBuffer())).metadata();
  assert.deepEqual([crop.format, crop.width, crop.height], ['jpeg', 960, 640]);
  await apply(createdClip.turnId);
  assert.equal((await api(bookmarksRoute)).filter(({ id }) => id === createdClip.turnId).length, 1);
  const operationId = randomUUID();
  const imageBase64 = (await sharp({ create: { width: 32, height: 24, channels: 3, background: '#224466' } }).webp().toBuffer()).toString('base64');
  const clipInput = { operationId, pageIndex: 1, rect: clipRecord.rect, borderColor: '#224466', imageMimeType: 'image/webp', imageBase64 };
  const directClip = await api(bookmarksRoute, 'POST', clipInput, 201);
  const readClipAsset = async () => Buffer.from(await (await fetch(origin + directClip.imageUrl)).arrayBuffer());
  const originalAsset = await readClipAsset();
  assert.equal((await api(bookmarksRoute, 'POST', clipInput, 201)).id, directClip.id);
  await api(bookmarksRoute, 'POST', { ...clipInput, borderColor: '#aa4455' }, 409);
  assert.deepEqual(await readClipAsset(), originalAsset);
  await api(`/api/bookmarks/${directClip.id}`, 'DELETE', undefined, 204);
  await api(bookmarksRoute, 'POST', clipInput, 409);
  const translated = await ask('Translate and store page 2');
  assert.equal(translated.turn.edit.applied, true);
  assert.equal((await api(translationRoute)).translation.markdown, '번역 검증 문장');
  await ask('Read page 2 translation');
  assert.equal(results.get('Read page 2 translation')[0].text, '번역 검증 문장');
  assert.equal(translationCalls, 1);
  assert.equal((await ask('Prepare an invalid comment')).turn.edit, undefined);
  await ask('Malformed PNG', { images: [{ name: 'bad.png', mimeType: 'image/png', base64: 'YWJj' }] }, 400);

  await mkdir(output, { recursive: true });
  browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome', headless: true });
  const page = await browser.newPage({ locale: 'ko-KR', viewport: { width: 1280, height: 900 } });
  const browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('pdfit.language', 'ko'));
  await page.goto(`${origin}/viewer/Scan/Parallel.pdf?engine=legacy&page=2`);
  await page.getByTestId('viewer-page-indicator').getByText('/ 40', { exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: '페이지 번호' }).inputValue(), '2');
  await page.getByTestId('page-translation-open').click();
  await page.getByText('번역 검증 문장', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, 'translation-saved.png') });
  await page.getByRole('button', { name: 'Bot', exact: true }).click();
  const bot = page.getByRole('dialog', { name: 'Bot' });
  const question = bot.getByRole('textbox', { name: '질문' });
  const send = bot.getByRole('button', { name: '질문 보내기' });
  const before = await api(commentsRoute);
  await question.fill('Prepare a comment');
  await send.click();
  await bot.getByRole('status').getByText('적용됨').last().waitFor();
  const pendingComment = (await api(`/api/book-bot/sessions?${query}&id=latest`)).session.turns.at(-1);
  assert.equal(browserPage, 2);
  assert.equal(pendingComment.question, 'Prepare a comment');
  assert.equal(pendingComment.edit.applied, true);
  assert.equal(await bot.getByRole('button', { name: '적용', exact: true }).count(), 0);
  await page.screenshot({ path: path.join(output, 'comment-applied.png') });
  const after = await api(commentsRoute);
  assert.equal(after.total, before.total + 1);
  assert.equal(after.comments[0].id, pendingComment.id);
  assert.equal(after.comments[0].body, 'Comment written by the fixture Bot');
  assert.equal(after.comments[0].images.length, 1);
  const image = after.comments[0].images[0];
  const archived = await fetch(`${origin}/api/book-comments/image?${query}&id=${pendingComment.id}&imageId=${image.id}`);
  assert.equal(archived.status, 200);
  assert.equal((await sharp(Buffer.from(await archived.arrayBuffer())).metadata()).format, 'webp');
  await page.reload();
  await page.getByRole('button', { name: 'Bot', exact: true }).click();
  await bot.getByRole('status').getByText('적용됨').last().waitFor();

  const thirdPage = await api('/api/ocr/page', 'POST', { ...book, pageIndex: 2 });
  await api('/api/ocr/page', 'PUT', { ...book, pageIndex: 2, revision: thirdPage.revision, text: 'Browser index term 8, 10' });
  const ocrBeforeImport = await api(ocrRoute);
  const appliedCount = await bot.getByRole('status').getByText('적용됨').count();
  await question.fill(indexFromOcr);
  await send.click();
  await bot.getByRole('log').getByText('저장된 OCR에서 찾아보기 항목 3개를 가져왔습니다.', { exact: true }).waitFor();
  await bot.getByRole('status').getByText('적용됨').nth(appliedCount).waitFor();
  const importTurn = (await api(`/api/book-bot/sessions?${query}&id=latest`)).session.turns.at(-1);
  assert.equal(importTurn.question, indexFromOcr);
  assert.equal(importTurn.edit.change.kind, 'index-import');
  assert.equal(importTurn.edit.applied, true);
  assert.equal((await api(ocrRoute)).text, ocrBeforeImport.text);
  const importedIndex = (await api(indexRoute)).stored.index;
  assert.equal(importedIndex.firstPdfPage, 3);
  assert.deepEqual(importedIndex.entries.find(({ term }) => term === 'Browser index term')?.pages, [8, 10]);
  await page.screenshot({ path: path.join(output, 'ocr-index-applied.png') });
  await page.getByTestId('viewer-index-open').click();
  const viewerIndex = page.getByRole('dialog', { name: '찾아보기', exact: true });
  await viewerIndex.getByText('Browser index term', { exact: true }).waitFor();
  await page.getByTestId('viewer-index-open').click();
  await viewerIndex.waitFor({ state: 'hidden' });
  await question.fill(indexMissingOcr);
  await send.click();
  await bot.getByRole('log').getByText('PDF 9쪽에 저장된 OCR이 없습니다. 해당 쪽을 스캔한 뒤 다시 시도해 주세요.', { exact: true }).waitFor();
  assert.deepEqual((await api(indexRoute)).stored.index, importedIndex);
  assert.equal(ocrIndexModelCalls, 0);
  await page.screenshot({ path: path.join(output, 'ocr-index-missing-page.png') });

  const png = await sharp({ create: { width: 96, height: 64, channels: 3, background: '#517599' } }).png().toBuffer();
  await question.evaluate((input, bytes) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], 'paste.png', { type: 'image/png' }));
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, [...png]);
  await bot.getByRole('button', { name: '이미지 첨부' }).click();
  const attachments = page.getByRole('dialog', { name: '이미지 첨부' });
  await attachments.getByRole('img', { name: 'paste.png' }).waitFor();
  const file = { name: 'selected.png', mimeType: 'image/png', buffer: png };
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), attachments.getByRole('button', { name: '이미지 파일 선택' }).click()]);
  await chooser.setFiles(file);
  await attachments.getByRole('img', { name: 'selected.png' }).waitFor();
  await attachments.getByRole('button', { name: 'paste.png 삭제' }).click();
  await page.screenshot({ path: path.join(output, 'image-attachments.png') });
  await page.keyboard.press('Escape');
  await attachments.waitFor({ state: 'hidden' });
  assert.ok(await bot.isVisible());
  await send.click();
  await bot.getByRole('log').getByText('Image received by fixture model.', { exact: true }).waitFor();
  assert.deepEqual(imageParts.map(({ type }) => type), ['text', 'image_url']);
  assert.match(imageParts[1].image_url.url, /^data:image\/jpeg;base64,/);
  await bot.getByRole('log').getByText('selected.png', { exact: true }).waitFor();
  const saved = (await api(`/api/book-bot/sessions?${query}&id=latest`)).session.turns.at(-1);
  assert.deepEqual(saved.imageNames, ['selected.png']);
  assert.doesNotMatch(JSON.stringify(saved), /base64|imageFingerprint/);
  await page.screenshot({ path: path.join(output, 'image-chat.png') });
  await question.fill('Show a bookstore link');
  await send.click();
  const storeLink = bot.getByRole('link', { name: 'YES24 fixture', exact: true });
  await storeLink.waitFor();
  assert.equal(await storeLink.getAttribute('href'), 'https://www.yes24.com/product/goods/12345');
  assert.equal(await storeLink.getAttribute('target'), '_blank');
  const active = (await api(`/api/book-bot/sessions?${query}&id=latest`)).session;
  const getActive = async () => (await api(`/api/book-bot/sessions?${query}&id=${active.id}`)).session;
  await question.fill('Rescan the page');
  await send.click();
  const receipt = await Promise.race([scanReceipt.promise, new Promise((_, reject) => {
    setTimeout(() => reject(new Error('Missing scan receipt')), 30000).unref();
  })]);
  assert.equal(receipt.status, 'scan_queued');
  await page.waitForFunction(async route => (await (await fetch(route)).json()).text.trim() === 'Page 2', ocrRoute);
  assert.equal((await getActive()).turns.length, active.turns.length);
  finishReaderTurn.resolve();
  await bot.getByText('PDF 2쪽 OCR 스캔을 완료했습니다.', { exact: true }).last().waitFor();
  await page.waitForFunction(async route => {
    const { session } = await (await fetch(route)).json();
    return session.turns.at(-1)?.scanNotice && !!session.turns.at(-1).answer;
  }, `/api/book-bot/sessions?${query}&id=${active.id}`);
  const completed = (await getActive()).turns.slice(active.turns.length);
  assert.deepEqual(completed.map(t => t.id), [completed[0].id, receipt.jobId]);
  assert.equal(completed[0].question, 'Rescan the page');
  assert.deepEqual(completed[1].scanNotice, { page: 2, ok: true });
  await page.screenshot({ path: path.join(output, 'scan-notice.png') });

  await api(outlineRoute, 'PUT', { entries: [{ ...outline[0], title: 'Page 2', page: null }] });
  traceContext = page.context();
  await traceContext.tracing.start({ screenshots: true, snapshots: true });
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${origin}/viewer/Scan/Parallel.pdf?engine=gpu&page=2`);
  await page.getByTestId('pdfgpu-scroll-area').waitFor();
  await page.getByTestId('viewer-page-indicator').getByText('/ 40', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Bot', exact: true }).click();
  const contentsButton = page.getByTestId('viewer-outline-open');
  const contents = page.getByRole('dialog', { name: '목차' });
  const pageLink = (number) => contents.getByTestId('pdf-outline-entry').filter({ hasText: 'Page 2' })
    .and(page.locator(`[data-page="${number ?? ''}"]`));
  const askFromViewer = async (prompt) => {
    const applied = bot.getByRole('status').getByText('적용됨');
    const count = await applied.count();
    await question.fill(prompt);
    await send.click();
    await applied.nth(count).waitFor();
  };
  await contentsButton.click();
  await pageLink(null).waitFor();
  await askFromViewer('Align the outline from OCR');
  assert.equal((await api(outlineRoute)).entries[0].page, 2);
  await pageLink(2).waitFor();
  await page.screenshot({ path: path.join(output, 'outline-aligned-while-open.png') });

  await contents.getByRole('button', { name: '닫기', exact: true }).click();
  await contents.waitFor({ state: 'hidden' });
  await askFromViewer('Change the outline page');
  assert.equal((await api(outlineRoute)).entries[0].page, 4);
  await contentsButton.click();
  await pageLink(4).waitFor({ timeout: 12_000 });
  await page.screenshot({ path: path.join(output, 'outline-updated-after-reopen.png') });

  await page.goto(`${origin}/viewer/Scan/Parallel.pdf?engine=legacy&page=2`);
  await page.getByTestId('viewer-page-indicator').getByText('/ 40', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Bot', exact: true }).click();
  await bot.getByText('Change the outline page', { exact: true }).waitFor();
  const oldResponse = Promise.withResolvers();
  const deliverOldResponse = Promise.withResolvers();
  await page.route(origin + outlineRoute, async route => {
    const response = await route.fetch();
    oldResponse.resolve((await response.json()).entries);
    await deliverOldResponse.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await contentsButton.click();
    assert.equal((await oldResponse.promise)[0].page, 4);
    await askFromViewer('Remove the outline');
    assert.deepEqual((await api(outlineRoute)).entries, []);
  } finally {
    deliverOldResponse.resolve();
  }
  await contents.getByTestId('pdf-outline-deleted').waitFor({ timeout: 12_000 });
  await page.screenshot({ path: path.join(output, 'outline-deleted-during-load.png') });

  await askFromViewer('Regenerate the outline');
  const outlineRow = (title) => contents.getByTestId('pdf-outline-entry').getByText(title, { exact: true });
  await outlineRow('Embedded fixture chapter').waitFor();
  assert.deepEqual((await api(outlineRoute)).entries, [{ ...outline[0], title: 'Embedded fixture chapter' }]);

  await askFromViewer('Build the outline from text');
  await outlineRow('8.1 Imported section').waitFor();
  assert.deepEqual((await api(outlineRoute)).entries.map(({ title, depth }) => [title, depth]),
    [['Chapter 8 Imported chapter', 0], ['8.1 Imported section', 1]]);
  await page.screenshot({ path: path.join(output, 'outline-built-from-text.png') });

  const sourceOcr = await api(ocrRoute);
  await api('/api/ocr/page', 'PUT', { ...book, pageIndex: 1, revision: sourceOcr.revision,
    text: 'Chapter 7\nGradients and initialization\n7.1 Problem definitions\n8. Next chapter' });
  assert.equal((await ask('Build the outline from OCR page 2')).turn.edit.applied, true);
  assert.ok((await api(outlineRoute)).entries.some(({ title }) => title === '7.1 Problem definitions'));
  const unnumbered = [
    { key: '0', title: 'Gradients and initialization', depth: 0, page: 2 },
    { key: '1', title: 'Problem definitions', depth: 1, page: 3 },
    { key: '2', title: 'Unmatched heading', depth: 1, page: 4 },
    { key: '3', title: 'Next chapter', depth: 0, page: 5 },
  ];
  await api(outlineRoute, 'PUT', { entries: unnumbered });
  await askFromViewer('Number this chapter using OCR');
  const numbered = (await api(outlineRoute)).entries;
  assert.deepEqual(numbered, [
    { ...unnumbered[0], title: '7. Gradients and initialization' },
    { ...unnumbered[1], title: '7.1 Problem definitions' },
    ...unnumbered.slice(2),
  ]);
  assert.equal(results.get('Number this chapter using OCR')[0].unresolved, 1);
  await outlineRow('7.1 Problem definitions').waitFor();
  await page.screenshot({ path: path.join(output, 'outline-numbered-from-ocr.png') });

  await askFromViewer('Rename the outline heading');
  await outlineRow('Updated fixture title').waitFor();
  const renamed = [{ ...numbered[0], title: 'Updated fixture title' }, ...numbered.slice(1)];
  assert.deepEqual((await api(outlineRoute)).entries, renamed);
  await ask('Reject a mixed outline deletion');
  assert.equal(results.get('Reject a mixed outline deletion')[0].error, 'invalid_arguments');
  assert.deepEqual((await api(outlineRoute)).entries, renamed);
  await askFromViewer('Remove one outline heading');
  await outlineRow('Next chapter').waitFor({ state: 'hidden' });
  assert.deepEqual((await api(outlineRoute)).entries, renamed.slice(0, 3));
  await page.screenshot({ path: path.join(output, 'outline-row-removed.png') });

  const ocrSeed = spawnSync('docker', ['exec', '-i', container, 'psql', '-XAt', '-U', 'books', '-d', 'books', '-v', 'ON_ERROR_STOP=1'], {
    encoding: 'utf8', input: `INSERT INTO book_page_ocr_search (folder, filename, page_index, source_size, source_modified_at, body)
    SELECT b.folder, b.filename, p.page_index, b.size, b.modified_at, p.body FROM books b
    CROSS JOIN (VALUES (1, 'Chapter 1 Start'), (4, '1.1 Prepare'), (32, E'Chapter 2 Deploy\n2.1 Run')) p(page_index, body)
    WHERE (b.folder, b.filename) = ('Scan', 'Parallel.pdf')
    ON CONFLICT (folder, filename, page_index) DO UPDATE SET body = excluded.body,
      source_size = excluded.source_size, source_modified_at = excluded.source_modified_at;`,
  });
  assert.equal(ocrSeed.status, 0, ocrSeed.stderr);
  await askFromViewer(buildFromAllOcr);
  const generated = (await api(outlineRoute)).entries;
  assert.deepEqual(generated.map(({ title, depth, page }) => [title, depth, page]), [
    ['Chapter 1 Start', 0, 2], ['1.1 Prepare', 1, 5], ['Chapter 2 Deploy', 0, 33], ['2.1 Run', 1, 33],
  ]);
  const linked = contents.getByTestId('pdf-outline-entry').filter({ hasText: '2.1 Run' });
  await linked.and(page.locator('[data-page="33"]')).waitFor();
  await bot.getByText(/목차 4개 항목을 만들고 4개에 PDF 쪽을 연결했습니다/).waitFor();
  assert.equal(ocrOutlineModelCalls, 0);
  await page.screenshot({ path: path.join(output, 'outline-built-from-all-ocr.png') });
  await linked.click();
  await page.waitForFunction(() => document.querySelector('[aria-label="페이지 번호"]')?.value === '33');
  assert.deepEqual((await api(outlineRoute)).entries, generated);

  await question.fill(exceedToolLimit);
  await send.click();
  await bot.getByText(`Fixture reply for ${exceedToolLimit}.`, { exact: true }).waitFor();
  assert.equal(toolLimitRecoveryCalls, 1);
  assert.equal(await bot.getByText('This text must stay hidden.', { exact: false }).count(), 0);
  assert.equal(await bot.getByRole('log').getByRole('alert').count(), 0);
  assert.equal(await bot.getByText('도구 호출 횟수 한도', { exact: true }).count(), 2);
  assert.equal(await bot.getByText('컨텍스트 한도', { exact: true }).count(), 0);
  await page.screenshot({ path: path.join(output, 'outline-tool-call-limit.png') });

  assert.deepEqual(browserErrors, []);
  const evidence = JSON.stringify({ pdf, toolResults: { pageOcr: pageOcr.source, clipScope: foreign.error },
    applied: ['clip', 'image comment', 'translation', 'outline', 'index', 'ocr'], outlineRefresh: ['open', 'reopen', 'in-flight load'],
    ocrOutline: { entries: generated, modelCalls: ocrOutlineModelCalls, clickedPdfPage: 33, toolCallsSkipped: 2, toolLimitRecoveryCalls },
    ocrIndex: { applied: importTurn.edit.applied, parsedTerms: 3, missingPage: 9, modelCalls: ocrIndexModelCalls },
    outlineActions: ['keyed title edit', 'OCR title numbering', 'embedded regeneration', 'pasted text', 'saved OCR text', 'row deletion', 'whole-outline deletion'],
    clipReplay: ['same ID and asset', 'changed request rejected', 'deleted clip stays deleted'], translationCalls,
    staleOcr: 409, yes24Fixture: mockYes24Calls.length, browserErrors, images: saved.imageNames }, null, 2);
  await writeFile(path.join(output, 'result.json'), evidence + '\n');
  console.log(evidence);
} finally {
  finishReaderTurn.resolve();
  await traceContext?.tracing.stop({ path: path.join(output, 'outline-refresh-trace.zip') });
  await browser?.close();
  if (serverId) await api(`/api/settings/ai-servers/${serverId}`, 'DELETE');
  upstream.closeAllConnections();
  await new Promise((resolve) => upstream.close(resolve));
}
