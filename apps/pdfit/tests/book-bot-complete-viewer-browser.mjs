import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';

const { PDFIT_TEST_ORIGIN: origin, PDFIT_TEST_PROJECT: project, PDFIT_TEST_CONTAINER: container, PDFIT_TEST_OUTPUT: output } = process.env;
assert.ok(origin && new URL(origin).hostname === '127.0.0.1' && new URL(origin).port !== '15203' && output);
assert.ok(/^pdfit-(?:bot-pages|viewer-bot-audit)-/.test(project ?? '') && container === `${project}-pdfit-1`);
assert.equal(spawnSync('docker', ['inspect', container, '--format', '{{index .Config.Labels "com.docker.compose.project"}}'],
  { encoding: 'utf8' }).stdout.trim(), project);

const book = { folder: 'Scan', filename: 'Parallel.pdf' };
const query = new URLSearchParams(book);
const documentUrl = `/api/folders/${book.folder}/files/${book.filename}`;
const sessions = `/api/book-bot/sessions?${query}`;
const turns = `/api/book-bot/turns?${query}`;
const steps = new Map();
const outcomes = new Map();
const evidence = [];
const mockFailures = [];
const pdf = (action, rest = {}) => ['pdf_page', { action, ...rest }];
const clip = (action, rest = {}) => ['book_clip', { action, ...rest }];
const comment = (action, rest = {}) => ['book_comment', { action, ...rest }];
const annotation = (action, rest = {}) => ['book_annotation', { action, ...rest }];
const details = (action, rest = {}) => ['book_details', { action, ...rest }];
const index = (action, rest = {}) => ['book_index', { action, ...rest }];
const translation = (action, rest = {}) => ['page_translation', { action, ...rest }];
const viewer = (action, rest = {}) => ['viewer', { action, ...rest }];
const file = (action, rest = {}) => ['pdf_document', { action, ...rest }];
const rect = { x: 0.15, y: 0.2, width: 0.3, height: 0.25 };

const provider = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages, tools } = JSON.parse(Buffer.concat(chunks));
    const system = messages?.[0]?.content ?? '';
    const user = messages?.[1]?.content ?? '';
    const question = (Array.isArray(user) ? user[0]?.text ?? '' : user).split('\nLatest reader question\n').at(-1);
    const completed = (messages ?? []).filter(({ role }) => role === 'tool').map(({ content }) => JSON.parse(content));
    const send = (delta, reason) => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`);
    };
    if (typeof system === 'string' && system.startsWith('Translate the complete source text')) {
      send({ content: '초기 번역' }, 'stop');
      return;
    }
    const next = steps.get(question)?.[completed.length];
    if (next) {
      const [name, args] = next;
      const schema = tools?.find(tool => tool.function.name === name)?.function.parameters;
      assert.ok(schema?.properties.action.enum.includes(args.action), `${name}.${args.action} is missing`);
      assert.ok(tools.length <= 19, `Too many tools: ${tools.length}`);
      send({ tool_calls: [{ index: 0, id: 'step-' + completed.length, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls');
      return;
    }
    if (steps.has(question)) outcomes.set(question, completed);
    send({ content: (String(system).includes('Start with exactly one line') ? 'TITLE: Viewer parity\n' : '') + `Completed ${question}.` }, 'stop');
  } catch (error) {
    mockFailures.push(error.message);
    res.writeHead(500).end(error.message);
  }
});

async function api(route, method = 'GET', request, status = 200, headers = {}) {
  const response = await fetch(origin + route, { method, signal: AbortSignal.timeout(60_000),
    headers: { 'Content-Type': 'application/json', ...headers }, body: request === undefined ? undefined : JSON.stringify(request) });
  const body = await response.text();
  assert.equal(response.status, status, body);
  return body ? JSON.parse(body) : undefined;
}

async function ask(question, actions, { write = false, images } = {}) {
  steps.set(question, actions);
  const turnId = randomUUID();
  const { revision } = await api(documentUrl + '/page-edit');
  const { session } = await api(turns, 'POST', { sessionId: null, turnId, revision: 0, question, images }, 200,
    { 'X-PDFit-Page-Revision': revision });
  const turn = session.turns.find(row => row.id === turnId);
  const calls = outcomes.get(question);
  assert.equal(calls?.length, actions.length, JSON.stringify({ question, calls, turn, mockFailures }));
  if (write) assert.equal(turn.edit?.applied, true, JSON.stringify({ question, calls, turn }));
  evidence.push({ question, calls: calls.map((call, position) => ({ name: actions[position][0], action: actions[position][1].action, error: call.error })), applied: turn.edit?.applied });
  return { id: turnId, calls };
}

function save(question, ...actions) { return ask(question, actions, { write: true }); }

await mkdir(output, { recursive: true });
provider.listen(0, '0.0.0.0');
await once(provider, 'listening');
let serverId;
let browser;
try {
  assert.deepEqual(await api('/api/settings/ai-servers'), []);
  serverId = (await api('/api/settings/ai-servers', 'POST', { name: 'Viewer parity fixture',
    url: `http://host.docker.internal:${provider.address().port}/v1`, models: { llm: 'qwen36-35b' }, botContextTokens: 16_384 }, 201)).id;
  const png = await sharp({ create: { width: 120, height: 90, channels: 3, background: '#b10d44' } }).png().toBuffer();
  const attachments = [{ mimeType: 'image/png', name: 'fixture.png', base64: png.toString('base64') }];
  const runLabel = randomUUID().slice(0, 8);

  const native = await ask('Read embedded text', [pdf('text', { page: 2 })]);
  assert.match(native.calls[0].text, /Page 2/);
  const cropped = await save('Create a clip with a note and red border', pdf('image', { page: 2 }),
    clip('create', { page: 2, rect, borderColor: '#b10d44', comment: 'Initial clip' }));
  await save('Edit the clip note and fill', clip('update', { id: cropped.id, comment: 'Updated clip', fillColor: '#204090', fillOpacity: 0.4 }));
  const clips = await ask('Read and see the clip', [clip('get', { id: cropped.id }), clip('image', { id: cropped.id })]);
  assert.equal(clips.calls[0].comment.text, 'Updated clip');
  assert.ok(clips.calls[1].width > 0 && clips.calls[1].height > 0);

  const note = await ask('Attach the clip, page crop and chat image to one comment', [comment('create', { body: 'Viewer parity note',
    referencePages: [2, 3], images: [{ clipId: cropped.id }, { page: 2, rect }, { attachment: 1 }] })], { write: true, images: attachments });
  const original = (await ask('List and read my note', [comment('list', { page: 3 }), comment('get', { id: note.id })])).calls[1];
  assert.deepEqual(original.referencePages, [2, 3]);
  assert.equal(original.images.length, 3);
  const keep = original.images[2].id;
  assert.ok((await ask('See the attached chat image', [comment('image', { id: note.id, imageId: keep })])).calls[0].width > 0);
  const revisedBody = 'Revised viewer note ' + runLabel;
  await save('Revise the note and keep one attachment', comment('update', { id: note.id, body: revisedBody, referencePages: [4], keepImageIds: [keep] }));
  const revised = (await ask('Read the revised note', [comment('get', { id: note.id })])).calls[0];
  assert.deepEqual(revised.images.map(item => item.id), [keep]);
  assert.deepEqual(revised.referencePages, [4]);
  assert.equal(revised.body.text, revisedBody);

  await save('Store a translation from provided text', translation('save_new', { page: 2, text: 'Fixture original ' + runLabel, source: 'en', target: 'ko' }));
  await save('Correct the saved translation', translation('edit', { page: 2, markdown: '교정한 번역문' }));
  await save('Change the default translation languages', translation('set_languages', { source: 'en', target: 'ja' }));
  const preferences = (await ask('Read the translation languages', [translation('preferences')])).calls[0];
  assert.deepEqual(preferences.languages, { source: 'en', target: 'ja' });
  assert.match(JSON.stringify(await api(`/api/page-translation?${query}&page=2`)), /교정한 번역문/);

  const shapes = [
    ['highlight', { rect }], ['text', { rect, text: 'Bot text box', fontSize: 18 }], ['ink', { points: [{ x: 0.1, y: 0.2 }, { x: 0.5, y: 0.7 }] }],
    ['rectangle', { rect }], ['circle', { rect }], ['line', { start: { x: 0.1, y: 0.2 }, end: { x: 0.5, y: 0.7 } }],
    ['arrow', { start: { x: 0.2, y: 0.3 }, end: { x: 0.5, y: 0.7 } }],
  ];
  const annotationPage = 22;
  const previousNotes = (await ask('Read existing test drawings', [annotation('list', { page: annotationPage })])).calls[0].annotations;
  for (const [position, row] of previousNotes.entries()) await save(`Clear the fixture drawing ${position}`, annotation('delete', { id: row.id }));
  for (const [shape, geometry] of shapes) await save(`Draw a ${shape}`, annotation('create', { page: annotationPage, shape, color: '#d02040', ...geometry }));
  const notes = (await ask('List the seven annotations', [annotation('list', { page: annotationPage })])).calls[0].annotations;
  assert.deepEqual(notes.map(row => row.shape).sort(), shapes.map(([shape]) => shape).sort());
  const drawing = notes.find(row => row.shape === 'rectangle');
  assert.deepEqual(drawing.rect, rect);
  await save('Make the rectangle green', annotation('update', { id: drawing.id, color: '#11aa33' }));
  await save('Delete the drawn circle', annotation('delete', { id: notes.find(row => row.shape === 'circle').id }));
  await save('Tag the book', details('add_tag', { tag: 'Parity fixture' }));
  await save('Color the tag', details('set_tag_color', { tag: 'Parity fixture', color: '#336699' }));
  await save('Favorite the book', details('set_favorite', { enabled: true }));
  await save('Save reading page 7', details('save_position', { page: 7 }));
  const stored = (await ask('Read the stored book details', [details('get')])).calls[0];
  assert.equal(stored.favorite, true);
  assert.equal(stored.resumePage, 7);
  assert.match(JSON.stringify(stored.tags), /Parity fixture/);
  await save('Create an index entry for mapping', index('edit', { term: 'Parity mapping', pages: [3, 8] }));
  await save('Change the printed index mapping', index('mapping', { mapping: [{ page: 1, offset: 2 }, { page: 14, removed: true }] }));
  const found = (await ask('Find the revised note by exact words', [details('find', { query: revisedBody, scope: 'book-comment' })])).calls[0];
  assert.equal(found.hits[0].id, note.id);
  const scan = await save('Scan just pages 4 to 5', pdf('scan_range', { startPage: 4, endPage: 5 }));
  let scanJob;
  for (let attempt = 0; attempt < 40; attempt++) {
    scanJob = (await api(`/api/ocr/scan?${query}`)).job;
    if (scanJob?.status === 'completed') break;
    await delay(100);
  }
  assert.deepEqual([scanJob?.id, scanJob?.startPage, scanJob?.endPage, scanJob?.processedPages, scanJob?.status], [scan.id, 4, 5, 2, 'completed']);
  await save('Delete the edited clip', clip('delete', { id: cropped.id }));
  assert.equal((await ask('Verify the deleted clip', [clip('image', { id: cropped.id })])).calls[0].error, 'not_found');

  browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chromium', headless: true, args: ['--enable-unsafe-webgpu'] });
  const context = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1550, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true });
  await context.addInitScript(() => localStorage.setItem('pdfit.language', 'ko'));
  const page = await context.newPage();
  const other = await context.newPage();
  const open = tab => tab.goto(`${origin}/viewer/${book.folder}/${book.filename}?page=2`);
  await Promise.all([open(page), open(other)]);
  const growingPage = page.getByTestId('viewer-page-indicator');
  await growingPage.getByText('/ 40', { exact: true }).waitFor();
  await other.getByTestId('viewer-page-indicator').getByText('/ 40', { exact: true }).waitFor();
  await page.bringToFront();
  await page.getByRole('button', { name: 'Bot', exact: true }).click();
  const bot = page.getByRole('dialog', { name: 'Bot' });
  const field = bot.getByRole('textbox', { name: '질문' });
  const send = bot.getByRole('button', { name: '질문 보내기' });
  await field.waitFor();
  const run = async (question, action, checkApplied = true) => {
    steps.set(question, [action]);
    const applied = bot.getByRole('status').getByText('적용됨');
    const count = await applied.count();
    await field.fill(question);
    await send.click();
    await page.getByText(`Completed ${question}.`, { exact: true }).waitFor();
    if (checkApplied) await applied.nth(count).waitFor();
    assert.equal(outcomes.get(question)?.[0]?.error, undefined);
    evidence.push({ question, browser: true, applied: checkApplied });
  };
  await run('Navigate this tab to PDF page 6', viewer('navigate', { page: 6 }));
  assert.equal(await growingPage.locator('input').inputValue(), '6');
  assert.equal(await other.getByTestId('viewer-page-indicator').locator('input').inputValue(), '2');
  await run('Zoom this tab to 150 percent', viewer('configure', { zoom: 150 }));
  await run('Read the viewer zoom', viewer('state'), false);
  assert.equal(outcomes.get('Read the viewer zoom')[0].viewer.zoom, 150);
  await run('Open search for the revised note', viewer('open', { panel: 'search', scope: 'book-comment', query: revisedBody }), false);
  await page.locator('[data-testid="viewer-search-open"][aria-expanded="true"]').waitFor({ state: 'attached' });
  await page.keyboard.press('Escape');
  await run('Select Page 2 in the document', viewer('select_text', { page: 2, text: 'Page 2' }));
  await run('Read the PDF selection', pdf('selection'), false);
  assert.equal(outcomes.get('Read the PDF selection')[0].selection, 'Page 2');
  await run('Copy the selected PDF text', file('copy'));
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Page 2');

  const pending = page.waitForEvent('download');
  await run('Download pages 2 and 3 as a PDF', file('download', { startPage: 2, endPage: 3 }));
  const downloaded = await pending;
  assert.equal(downloaded.suggestedFilename(), 'Parallel-2-3.pdf');
  const chunks = [];
  for await (const chunk of await downloaded.createReadStream()) chunks.push(chunk);
  assert.equal((await PDFDocument.load(Buffer.concat(chunks))).getPageCount(), 2);
  const pasteImage = async () => {
    await field.evaluate((target, bytes) => {
      const attachments = new DataTransfer();
      attachments.items.add(new File([new Uint8Array(bytes)], 'fixture.png', { type: 'image/png' }));
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: attachments, bubbles: true, cancelable: true }));
    }, [...png]);
  };
  await pasteImage();
  await run('Use my image as the book cover', file('set_cover', { attachment: 1 }));
  assert.ok((await api('/api/covers')).overrides.some(row => row.filename === book.filename && row.source === 'upload'));
  await run('Restore the original book cover', file('restore_cover'));
  assert.ok(!(await api('/api/covers')).overrides.some(row => row.filename === book.filename));
  await page.screenshot({ path: path.join(output, 'viewer-command.png') });

  const originalPdfBefore = await PDFDocument.load(await (await fetch(origin + documentUrl, { cache: 'no-store' })).arrayBuffer());
  await run('Rotate PDF page 2 to the right', file('edit', { page: 2, operation: 'right' }));
  const originalPdf = await fetch(origin + documentUrl, { cache: 'no-store' });
  const reloadedPdf = await PDFDocument.load(await originalPdf.arrayBuffer());
  assert.equal(reloadedPdf.getPage(1).getRotation().angle, (originalPdfBefore.getPage(1).getRotation().angle + 90) % 360);
  await growingPage.getByText('/ 40', { exact: true }).waitFor();
  await run('Put PDF page 2 back upright', file('edit', { page: 2, operation: 'left' }));
  await growingPage.getByText('/ 40', { exact: true }).waitFor();
  await pasteImage();
  await run('Insert my image after the last page', file('edit', { page: 40, operation: 'insert-after', attachment: 1 }));
  await growingPage.getByText('/ 41', { exact: true }).waitFor();
  const pdfWithImage = await PDFDocument.load(await (await fetch(origin + documentUrl, { cache: 'no-store' })).arrayBuffer());
  assert.equal(pdfWithImage.getPageCount(), 41);
  await pasteImage();
  await run('Replace page 41 with my image', file('edit', { page: 41, operation: 'replace', attachment: 1 }));
  await growingPage.getByText('/ 41', { exact: true }).waitFor();
  await run('Delete the temporary PDF page 41', file('edit', { page: 41, operation: 'delete' }));
  await growingPage.getByText('/ 40', { exact: true }).waitFor();
  const finalPdf = await PDFDocument.load(await (await fetch(origin + documentUrl, { cache: 'no-store' })).arrayBuffer());
  assert.equal(finalPdf.getPageCount(), 40);
  await save('Delete the edited book comment', comment('delete', { id: note.id }));
  assert.equal((await ask('Verify the deleted book comment', [comment('get', { id: note.id })])).calls[0].error, 'not_found');
  assert.deepEqual(mockFailures, []);
  await writeFile(path.join(output, 'viewer-parity.json'), JSON.stringify({ status: 'passed', evidence }, null, 2));
} catch (error) {
  await writeFile(path.join(output, 'viewer-parity.json'), JSON.stringify({ status: 'failed', evidence, mockFailures, error: String(error.stack) }, null, 2));
  throw error;
} finally {
  await browser?.close();
  if (serverId) await api(`/api/settings/ai-servers/${serverId}`, 'DELETE');
  provider.close();
  provider.closeAllConnections();
}
