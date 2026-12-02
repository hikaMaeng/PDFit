import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const { PDFIT_TEST_ORIGIN: origin, PDFIT_TEST_PROJECT: project, PDFIT_TEST_CONTAINER: container, PDFIT_TEST_OUTPUT: output } = process.env;
assert.ok(origin && new URL(origin).hostname === '127.0.0.1' && new URL(origin).port !== '15203' && output);
assert.ok(project?.startsWith('pdfit-bot-pages-') && container === `${project}-pdfit-1`);
const inspected = spawnSync('docker', ['inspect', container, '--format', '{{index .Config.Labels "com.docker.compose.project"}}'], { encoding: 'utf8' });
assert.equal(inspected.status, 0, inspected.stderr);
assert.equal(inspected.stdout.trim(), project);

const book = new URLSearchParams({ folder: 'Scan', filename: 'Parallel.pdf' });
const sessions = `/api/book-bot/sessions?${book}`;
const turns = `/api/book-bot/turns?${book}`;
const settings = '/api/settings/ai-servers';
const first = 'Question in session Alpha';
const second = 'Question in session Beta';
const gates = new Map([first, second].map((question) => [question, Promise.withResolvers()]));
const upstreamOrder = [];

async function api(route, method = 'GET', body, status = 200) {
  const response = await fetch(origin + route, { method, signal: AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const content = await response.text();
  assert.equal(response.status, status, content);
  return content ? JSON.parse(content) : undefined;
}

const upstream = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { messages } = JSON.parse(Buffer.concat(chunks));
  const question = messages[1].content.split('\nLatest reader question\n').at(-1);
  const gate = gates.get(question);
  if (!gate) { res.writeHead(400).end(); return; }
  const name = question === first ? 'Alpha' : 'Beta';
  const frame = (content, finish_reason = null) =>
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason }] })}\n\n`;
  upstreamOrder.push(`start ${name}`);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(frame(`TITLE: ${name} chat\n${name} partial reply.`));
  await gate.promise;
  upstreamOrder.push(`finish ${name}`);
  res.end(frame(' Final reply.', 'stop') + 'data: [DONE]\n\n');
});
upstream.listen(0, '0.0.0.0');
await once(upstream, 'listening');

let serverId;
let browser;
let context;
let page;
try {
  assert.deepEqual(await api(settings), []);
  assert.deepEqual((await api(sessions)).sessions, []);
  ({ id: serverId } = await api(settings, 'POST', {
    name: 'Parallel Bot fixture', url: `http://host.docker.internal:${upstream.address().port}/v1`,
    models: { llm: 'book-bot-fixture' }, ocrConcurrency: 2, botContextTokens: 32_768,
  }, 201));
  await mkdir(output, { recursive: true });
  browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome', headless: true });
  context = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1280, height: 900 } });
  await context.tracing.start({ screenshots: true, snapshots: true });
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') browserErrors.push(message.text()); });
  await page.addInitScript(() => localStorage.setItem('pdfit.language', 'ko'));
  await page.goto(`${origin}/viewer/Scan/Parallel.pdf?engine=legacy&page=2`);
  await page.getByTestId('viewer-page-indicator').getByText('/ 40', { exact: true }).waitFor();
  const toolbar = page.getByRole('button', { name: 'Bot', exact: true });
  await toolbar.click();
  const bot = page.getByRole('dialog', { name: 'Bot' });
  const log = bot.getByRole('log');
  const question = bot.getByRole('textbox', { name: '질문' });
  const send = bot.getByRole('button', { name: '질문 보내기' });
  const history = bot.getByRole('button', { name: '이전 채팅' });
  const newChat = bot.getByRole('button', { name: '새 채팅' });
  const row = (name) => bot.getByRole('list', { name: '이전 채팅' }).getByRole('button', { name });
  const waitTurn = () => page.waitForRequest((request) => request.method() === 'POST' && request.url() === origin + turns);
  const typeAndSend = async (text) => {
    await question.fill(text);
    const [request] = await Promise.all([waitTurn(), send.click()]);
    return request.postDataJSON();
  };

  const alpha = await typeAndSend(first);
  assert.equal(alpha.sessionId, null);
  await log.getByText('Alpha partial reply.', { exact: true }).waitFor();
  assert.ok(await send.isDisabled());
  assert.ok(await newChat.isEnabled());
  await history.click();
  await row(first).click();
  await log.getByText('Alpha partial reply.', { exact: true }).waitFor();
  await newChat.click();
  await bot.getByText('이 책에 대해 질문하거나 요약을 요청해 보세요.', { exact: true }).waitFor();
  assert.equal(await question.inputValue(), '');
  assert.equal(await log.getByText(first, { exact: true }).count(), 0);

  const beta = await typeAndSend(second);
  assert.ok(beta.sessionId && beta.sessionId !== alpha.turnId);
  await log.getByText('Beta partial reply.', { exact: true }).waitFor();
  assert.deepEqual(upstreamOrder, ['start Alpha', 'start Beta']);
  assert.equal((await api(`${sessions}&id=${beta.sessionId}`)).session.turns.length, 0);
  await api(turns, 'POST', { ...beta, turnId: randomUUID(), question: 'Competing Beta turn' }, 409);
  await history.click();
  await row(first).waitFor();
  await row(second).click();
  await log.getByText('Beta partial reply.', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, 'beta-streaming.png') });

  gates.get(second).resolve();
  await log.getByText('Beta partial reply. Final reply.', { exact: true }).waitFor();
  const betaDraft = 'Unsent Beta draft';
  await question.fill(betaDraft);
  await history.click();
  await row(first).click();
  await log.getByText('Alpha partial reply.', { exact: true }).waitFor();
  assert.equal(await log.getByText(second, { exact: true }).count(), 0);
  await bot.getByRole('button', { name: '닫기', exact: true }).click();
  await bot.waitFor({ state: 'hidden' });
  await toolbar.click();
  await log.getByText('Alpha partial reply.', { exact: true }).waitFor();
  assert.ok(await question.isDisabled());

  await history.click();
  await row(/Beta chat/).click();
  assert.equal(await question.inputValue(), betaDraft);
  gates.get(first).resolve();
  await history.click();
  await row(/Alpha chat/).waitFor();
  await page.screenshot({ path: path.join(output, 'chat-history.png') });
  await row(/Alpha chat/).click();
  await log.getByText('Alpha partial reply. Final reply.', { exact: true }).waitFor();
  assert.equal(await question.inputValue(), '');
  const saved = await Promise.all([alpha.turnId, beta.sessionId].map(async (id) => (await api(`${sessions}&id=${id}`)).session));
  assert.deepEqual(saved.map(({ turns: savedTurns }) => savedTurns.map(({ question: text, answer }) => [text, answer])),
    [[[first, 'Alpha partial reply. Final reply.']], [[second, 'Beta partial reply. Final reply.']]]);

  await page.reload();
  await toolbar.click();
  await log.getByText('Alpha partial reply. Final reply.', { exact: true }).waitFor();
  await history.click();
  await row(/Beta chat/).click();
  await log.getByText('Beta partial reply. Final reply.', { exact: true }).waitFor();
  assert.deepEqual(upstreamOrder, ['start Alpha', 'start Beta', 'finish Beta', 'finish Alpha']);
  assert.deepEqual(browserErrors, []);
  console.log(JSON.stringify({ upstreamOrder, saved: saved.map(({ id, turns: savedTurns }) => ({ id, turns: savedTurns.length })),
    sameSessionConflict: 409, restoredDraft: true, browserErrors }, null, 2));
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  for (const gate of gates.values()) gate.resolve();
  await context?.tracing.stop({ path: path.join(output, 'trace.zip') });
  await browser?.close();
  if (serverId) await api(`${settings}/${serverId}`, 'DELETE');
  upstream.closeAllConnections();
  await new Promise((resolve) => upstream.close(resolve));
}
