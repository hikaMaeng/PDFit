import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { chromium } from 'playwright';
import { createBookBotRouter } from '../../../packages/pdfit/dist/server/book-bot/router.js';
import { createPageNumberPdf } from './acceptance/lib/pdf-fixtures.mjs';

const output = process.env.PDFIT_TEST_OUTPUT ?? 'test/20261202/book-bot-freshness';
const dist = fileURLToPath(new URL('../dist', import.meta.url));
const book = { folder: 'BotFixture', filename: 'Freshness.pdf' };
const bookPath = new URLSearchParams(book);
const sessions = new Map();
const connections = new Set();
let heldSessionRead;
const source = { title: 'Freshness fixture', outline: [] };
const belongsToBook = (session, target) => session.folder === target.folder && session.filename === target.filename;
const store = {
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
};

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
  resolveModel: async () => ({ baseUrl: 'http://model.invalid/v1', model: 'bot-freshness-fixture' }),
  request: async (_url, { body }) => {
    const { messages } = JSON.parse(body);
    const question = messages.at(-1).content.split('\nLatest reader question\n')[1];
    const answer = question ? `${messages[0].content.includes('TITLE:') ? 'TITLE: Fixture chat\n' : ''}Reply to ${question}`
      : JSON.stringify({ outlineKeys: [], readerClips: false, readerComments: false });
    const frame = JSON.stringify({ choices: [{ index: 0, delta: { content: answer }, finish_reason: 'stop' }] });
    return new Response(`data: ${frame}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
  },
}));
app.get('/api/folders/:folder/files/:filename/page-edit', (_req, res) => res.json({ revision: 'fixture-revision' }));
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
async function post(endpoint, input, status = 200) {
  const response = await fetch(`${origin}/api/book-bot/${endpoint}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  assert.equal(response.status, status, text);
  return JSON.parse(text);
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
