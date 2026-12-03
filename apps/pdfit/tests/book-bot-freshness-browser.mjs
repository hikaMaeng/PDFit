import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { chromium } from 'playwright';
import { createBookBotEdits } from '../../../packages/pdfit/dist/server/book-bot/edits.js';
import { createBookBotRouter } from '../../../packages/pdfit/dist/server/book-bot/router.js';
import { PdfPageEditError } from '../../../packages/pdfit/dist/server/pdf-page-edit/editPdfPage.js';
import { createPageNumberPdf } from './acceptance/lib/pdf-fixtures.mjs';

const output = process.env.PDFIT_TEST_OUTPUT ?? 'test/20261202/book-bot-freshness';
const dist = fileURLToPath(new URL('../dist', import.meta.url));
const book = { folder: 'BotFixture', filename: 'Freshness.pdf' };
const bookPath = new URLSearchParams(book);
const sessions = new Map();
const connections = new Set();
let heldSessionRead;
const source = { title: 'Freshness fixture', outline: [] };
const originalOutline = [{ key: '0', title: 'Original chapter', page: 1, depth: 0 }];
const proposedOutline = [{ ...originalOutline[0], title: 'Proposed chapter' }];
const manualOutline = [{ ...originalOutline[0], title: 'Concurrent manual chapter' }];
const conflictQuestion = 'Change outline with a concurrent manual edit';
const revisionQuestion = 'Change outline while the PDF revision advances';
const invalidScanQuestion = 'Request a scan of an invalid page';
let invalidScanResult;
let scanRequests = 0;
let fileRevision = 'fixture-revision';
const belongsToBook = (session, target) => session.folder === target.folder && session.filename === target.filename;
const store = {
  scanJobs: {
    async pending() { return []; },
    async enqueue() { scanRequests += 1; throw new Error('Fixture does not run real OCR'); },
  },
  async create(target, id) {
    if (!sessions.has(id)) {
      sessions.set(id, { ...target, id, title: null, createdAt: new Date().toISOString(), turns: [], historySummary: null });
    }
    return this.get(target, id);
  },
  async list(target) {
    return [...sessions.values()].filter(session => belongsToBook(session, target))
      .map(({ id, title, createdAt }) => ({ id, title, createdAt }));
  },
  async get(target, id) {
    const session = id ? sessions.get(id) : [...sessions.values()].reverse().find(row => belongsToBook(row, target));
    return session && belongsToBook(session, target) ? structuredClone(session) : null;
  },
  async saveTurn(target, sessionId, revision, turn, title) {
    const id = sessionId ?? turn.id;
    if (!sessionId) await this.create(target, id);
    const session = sessions.get(id);
    if (!session || !belongsToBook(session, target) || session.turns.length !== revision) return null;
    session.title ??= title;
    session.turns.push(turn);
    return structuredClone(session);
  },
  async source() { return source; },
  async markEditApplied(target, sessionId, turnId) {
    const session = sessions.get(sessionId);
    assert.ok(session && belongsToBook(session, target));
    session.turns.find(turn => turn.id === turnId).editApplied = true;
  },
};
const ocr = { async pdfPageCount() { return 2; } };
const edits = createBookBotEdits({
  async getBookOutline() { return source.outline; },
  async setBookOutline(_folder, _filename, entries) { source.outline = entries; },
}, ocr);

const app = express();
app.use(express.json());
app.get('/api/book-bot/updates', (_req, res, next) => {
  connections.add(res);
  res.once('close', () => connections.delete(res));
  next();
});
app.get('/api/book-bot/sessions', async (req, res, next) => {
  if (!heldSessionRead || req.query.id !== heldSessionRead.id) return next();
  const held = heldSessionRead;
  heldSessionRead = undefined;
  const session = await store.get(book, held.id);
  held.started.resolve();
  await held.release.promise;
  res.set('Cache-Control', 'no-store').json({ session, context: source });
});
app.use('/api/book-bot', createBookBotRouter({
  store,
  pageEdits: {
    async ready() {},
    async version() { return fileRevision; },
    async write(_book, revision, work) {
      if (revision !== undefined && revision !== fileRevision) throw new PdfPageEditError('conflict');
      return work();
    },
  },
  library: { ocr, edits },
  resolveModel: async () => ({ baseUrl: 'http://model.invalid/v1', model: 'bot-freshness-fixture' }),
  request: async (_url, { body }) => {
    const { messages } = JSON.parse(body);
    const question = messages.find(message => message.role === 'user').content.split('\nLatest reader question\n')[1];
    const results = messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
    const requestedTool = question === conflictQuestion || question === revisionQuestion
      ? { name: 'edit_book_outline', args: { entries: proposedOutline } }
      : question === invalidScanQuestion ? { name: 'pdf_page', args: { action: 'scan', page: 9 } } : null;
    let delta;
    let finish_reason = 'stop';
    if (requestedTool && !results.length) {
      delta = { tool_calls: [{ index: 0, id: 'fixture-tool', type: 'function',
        function: { name: requestedTool.name, arguments: JSON.stringify(requestedTool.args) } }] };
      finish_reason = 'tool_calls';
    } else {
      if (question === conflictQuestion) {
        assert.equal(results[0].status, 'queued_for_save');
        source.outline = manualOutline;
      }
      if (question === revisionQuestion) {
        assert.equal(results[0].status, 'queued_for_save');
        fileRevision = 'replacement-revision';
      }
      if (question === invalidScanQuestion) invalidScanResult = results[0];
      const answer = question ? `${messages[0].content.includes('TITLE:') ? 'TITLE: Fixture chat\n' : ''}Reply to ${question}`
      : JSON.stringify({ outlineKeys: [], readerClips: false, readerComments: false });
      delta = { content: answer };
    }
    const frame = JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] });
    return new Response(`data: ${frame}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
  },
}));
app.get('/api/folders/:folder/files/:filename/page-edit', (_req, res) => res.json({ revision: fileRevision }));
app.get('/api/folders/:folder/files/:filename', (_req, res) => res.type('application/pdf').send(app.locals.pdf));
app.get('/api/ocr/scan', (_req, res) => res.json({ job: null }));
app.get('/api/outlines/:folder/:filename', (_req, res) => res.json({ entries: source.outline }));
app.get('/api/viewer-state/:folder/:filename', (_req, res) => res.json(null));
app.get('/api/events', (_req, res) => res.sendStatus(204));
app.use('/api', (_req, res) => res.json([]));
app.use(express.static(dist));
app.get('/viewer/*', (_req, res) => res.sendFile(path.join(dist, 'viewer', 'index.html')));

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
let context;
let page;
let releaseRead;
const pageErrors = [];
const passed = [];
async function post(endpoint, input, status = 200, headers = {}) {
  const response = await fetch(`${origin}/api/book-bot/${endpoint}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  assert.equal(response.status, status, text);
  return text ? JSON.parse(text) : undefined;
}

try {
  await mkdir(output, { recursive: true });
  browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });
  app.locals.pdf = Buffer.from(await createPageNumberPdf(browser, 2, 'Book Bot fixture'));
  context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 900 } });
  await context.tracing.start({ screenshots: true, snapshots: true });
  page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('pdfit.language', 'en'));
  const addTurn = (question, sessionId = null) => post(`turns?${bookPath}`, {
    sessionId, revision: sessions.get(sessionId)?.turns.length ?? 0, turnId: randomUUID(), question, currentPage: 1,
  });
  const { session } = await addTurn('Initial turn');

  await page.goto(`${origin}/viewer/${book.folder}/${book.filename}?engine=legacy&page=1`);
  await page.getByTestId('viewer-page-indicator').getByText('/ 2', { exact: true }).waitFor();
  const button = page.getByRole('button', { name: 'Bot', exact: true });
  const bot = page.getByRole('dialog', { name: 'Bot' });
  const question = bot.getByRole('textbox', { name: 'Question' });
  const reply = (text) => bot.getByRole('log').getByText(`Reply to ${text}`, { exact: true });

  await button.click();
  await reply('Initial turn').waitFor();
  await question.fill('Unsent content');
  await addTurn('Change while open', session.id, 1);
  await reply('Change while open').waitFor();
  assert.equal(await question.inputValue(), 'Unsent content');
  passed.push('Visible transcript refresh preserves draft');

  const held = { id: session.id, started: Promise.withResolvers(), release: Promise.withResolvers() };
  heldSessionRead = held;
  releaseRead = held.release.resolve;
  await addTurn('Change during read', session.id);
  const deadline = AbortSignal.timeout(10_000);
  await Promise.race([
    held.started.promise,
    new Promise((_, reject) => deadline.addEventListener('abort', () => reject(deadline.reason), { once: true })),
  ]);
  await addTurn('Newer change during read', session.id);
  releaseRead();
  await reply('Newer change during read').waitFor();
  assert.equal(await question.inputValue(), 'Unsent content');
  passed.push('Update during an in-flight cache read is retained');

  await bot.getByRole('button', { name: 'Close', exact: true }).click();
  await bot.waitFor({ state: 'hidden' });
  await addTurn('Change while closed', session.id);
  await button.click();
  await reply('Change while closed').waitFor();
  assert.equal(await question.inputValue(), 'Unsent content');
  passed.push('Reopened cached transcript catches up');

  const history = bot.getByRole('list', { name: 'Chat history' });
  await bot.getByRole('button', { name: 'Chat history' }).click();
  await history.getByRole('button', { name: /Fixture chat/ }).waitFor();
  await post(`sessions?${bookPath}&id=${randomUUID()}`, undefined, 201);
  await history.getByRole('button', { name: /Untitled chat/ }).waitFor();
  await history.getByRole('button', { name: /Fixture chat/ }).click();
  assert.equal(await question.inputValue(), 'Unsent content');
  passed.push('Open history shows a newly created session');

  assert.equal(connections.size, 1);
  for (const connection of connections) connection.end();
  await addTurn('Change across reconnect', session.id);
  await reply('Change across reconnect').waitFor();
  assert.equal(await question.inputValue(), 'Unsent content');
  assert.deepEqual(pageErrors, []);
  passed.push('Reconnected stream refreshes the selected transcript');
  await page.screenshot({ path: path.join(output, 'book-bot-freshness.png') });

  await addTurn(invalidScanQuestion, session.id);
  assert.deepEqual(invalidScanResult, { error: 'invalid_arguments' });
  assert.equal(scanRequests, 0);
  passed.push('A scan outside the PDF is rejected before it enters the queue');

  const conflictPath = new URLSearchParams({ ...book, filename: 'Conflict.pdf' });
  const conflictNotice = bot.getByText('The PDF or saved data changed. Ask Bot to prepare the edit again.', { exact: true });
  source.outline = originalOutline;
  await page.goto(`${origin}/viewer/${book.folder}/Conflict.pdf?engine=legacy&page=1`);
  await page.getByTestId('viewer-page-indicator').getByText('/ 2', { exact: true }).waitFor();
  await button.click();
  await question.fill(conflictQuestion);
  await bot.getByRole('button', { name: 'Send question' }).click();
  await bot.getByText('Proposed chapter · 1', { exact: true }).waitFor();
  assert.deepEqual(source.outline, manualOutline);
  const savedConflict = [...sessions.values()].find(row => row.filename === 'Conflict.pdf');
  assert.equal(savedConflict.turns.length, 1);
  assert.equal(savedConflict.turns[0].editApplied, undefined);
  await bot.getByRole('button', { name: 'Retry', exact: true }).click();
  await conflictNotice.waitFor();
  assert.deepEqual(source.outline, manualOutline);
  passed.push('A first-chat edit conflicting with newer data stays visible and leaves the manual edit intact');
  await page.screenshot({ path: path.join(output, 'book-bot-first-chat-conflict.png') });

  source.outline = proposedOutline;
  const editRequest = { sessionId: savedConflict.id, turnId: savedConflict.turns[0].id };
  await post(`edits?${conflictPath}`, editRequest, 204);
  await bot.getByText('Applied', { exact: true }).waitFor();
  await conflictNotice.waitFor({ state: 'hidden' });
  await bot.getByRole('button', { name: 'Close', exact: true }).click();
  await button.click();
  await bot.getByText('Applied', { exact: true }).waitFor();
  assert.equal(savedConflict.turns[0].editApplied, true);
  assert.deepEqual(pageErrors, []);
  passed.push('An externally applied edit clears the obsolete conflict and persists on reopen');

  source.outline = originalOutline;
  const staleTurnId = randomUUID();
  await post(`turns?${bookPath}`, { sessionId: null, revision: 0, turnId: staleTurnId, question: revisionQuestion }, 409,
    { 'X-Pdfit-Page-Revision': fileRevision });
  assert.equal(sessions.has(staleTurnId), false);
  assert.deepEqual(source.outline, originalOutline);
  passed.push('A changed PDF revision blocks the prepared change before it reaches storage');
  console.log(JSON.stringify({ origin, passed, pageErrors }, null, 2));
  await writeFile(path.join(output, 'result.json'), JSON.stringify({ origin, passed, pageErrors }, null, 2));
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  releaseRead?.();
  await context?.tracing.stop({ path: path.join(output, 'trace.zip') });
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
