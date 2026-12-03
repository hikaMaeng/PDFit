import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { chromium } from 'playwright';
import { readServerSentData } from '../../../packages/pdfit/dist/common/protocol/server-sent-data.js';

const origin = process.env.PDFIT_SPEECH_TEST_ORIGIN;
const upstream = process.env.PDFIT_SPEECH_TEST_APIBOND;
const llm = process.env.PDFIT_SPEECH_TEST_LLM;
const voice = process.env.PDFIT_SPEECH_TEST_VOICE;
const output = process.env.PDFIT_SPEECH_TEST_OUTPUT;
if (!origin || !upstream || !llm || !voice || !output) throw new Error('Set the isolated runtime, APIbond, LLM, voice and output variables from the test plan.');
const target = { folder: 'Fixtures', filename: 'Speech fixture.pdf' };
const source = [
  '42  문서 머리말', '', '## 2. 실험 결과',
  '모터를 켜면 펌프가 물을 위쪽으로 보냅니다. 이때 물의 높이를 두 차례 기록했습니다.',
  '', '| 장치 | 식별자 |', '| --- | --- |', '| 펌프 | 표전용문구 |',
  '', '그림 2. 그림전용문구', '',
  '실험을 마친 뒤에는 모터를 끄고 남은 물을 모두 비웠습니다. 다음 날에도 같은 순서로 측정했습니다.',
].join('\n');
const speechPath = '/api/ocr/page/speech';
const requests = [];
const result = { origin, requests, pageErrors: [], consoleErrors: [] };
const api = async (route, method = 'GET', body) => {
  const response = await fetch(origin + route, { method, headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) });
  assert.ok(response.ok, `${method} ${route} ${response.status}`);
  return response.status === 204 ? undefined : response.json();
};

await mkdir(output, { recursive: true });
assert.deepEqual(await api('/api/settings/ai-servers'), []);
for (const pageIndex of [0, 1]) {
  const page = await api('/api/ocr/page', 'POST', { ...target, pageIndex });
  if (!pageIndex) await api('/api/ocr/page', 'PUT', { ...target, pageIndex, revision: page.revision, text: source });
}
const proxy = createServer(async (req, res) => {
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  try {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const body = Buffer.concat(chunks);
    const payload = JSON.parse(body);
    assert.ok(['/v1/chat/completions', '/v1/audio/speech'].includes(req.url));
    requests.push({ path: req.url, ...(req.url.endsWith('/audio/speech') ? payload : { model: payload.model }) });
    const response = await fetch(upstream + req.url, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body, signal: controller.signal });
    res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') });
    await pipeline(Readable.fromWeb(response.body), res);
  } catch (error) {
    if (controller.signal.aborted) return;
    if (!res.headersSent) res.writeHead(502);
    res.end(String(error));
  }
});
proxy.listen(0, '0.0.0.0');
await once(proxy, 'listening');
const modelUrl = `http://host.docker.internal:${proxy.address().port}/v1`;
let browser;
let id;
try {
  browser = await chromium.launch({ channel: process.env.PDFIT_TEST_CHANNEL ?? 'chrome' });
  const context = await browser.newContext({ viewport: { width: 1240, height: 900 }, locale: 'ko-KR' });
  context.setDefaultTimeout(20_000);
  await context.addInitScript(() => {
    localStorage.setItem('pdfit.language', 'ko');
    localStorage.setItem('pdfit.color-mode', 'dark');
    const NativeAudio = window.Audio;
    const nativeFetch = window.fetch;
    window.fetch = async (input, init) => {
      const response = await nativeFetch(input, init);
      if (input === '/api/ocr/page/speech' && response.ok) {
        void response.clone().text().then((body) => { window.speechEvents = body; }, () => undefined);
      }
      return response;
    };
    window.speechStarts = [];
    window.Audio = class extends NativeAudio {
      constructor(src) { super(src); window.speechAudio = this; }
      play() { window.speechStarts.push(this.currentTime); return super.play(); }
    };
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => result.pageErrors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') result.consoleErrors.push(message.text()); });
  await page.goto(origin + '/settings');
  await page.getByRole('button', { name: '서버 추가', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'AI 서버 추가' });
  await settings.getByRole('textbox', { name: '서버 이름' }).fill('Speech fixture');
  await settings.getByRole('textbox', { name: '서버 URL' }).fill(modelUrl);
  await settings.getByRole('checkbox', { name: '음성 합성 사용' }).check();
  const model = settings.getByRole('textbox', { name: '음성 합성 모델' });
  assert.equal(await model.getAttribute('placeholder'), 'qwen3-tts-1.7b-base');
  assert.equal(await model.inputValue(), '');
  await settings.getByRole('textbox', { name: '목소리 ID' }).fill(voice);
  await settings.getByText('APIbond에 등록된 목소리 ID를 입력하세요.', { exact: false }).scrollIntoViewIfNeeded();
  await settings.screenshot({ path: path.join(output, 'ai-server.png') });
  await settings.getByRole('button', { name: '저장', exact: true }).click();
  await settings.waitFor({ state: 'hidden' });
  const [server] = await api('/api/settings/ai-servers');
  id = server.id;
  assert.equal(server.models.tts, 'qwen3-tts-1.7b-base');
  assert.equal(server.models.ttsVoice, voice);
  await api('/api/settings/ai-servers/' + id, 'PATCH', { llmCandidates: [{ name: llm }] });

  await page.goto(`${origin}/viewer/${target.folder}/${encodeURIComponent(target.filename)}?page=1`);
  await page.getByRole('button', { name: '페이지 텍스트 읽기', exact: true }).click();
  const popup = page.getByRole('dialog', { name: '1페이지 텍스트', exact: true });
  const button = (name) => popup.getByRole('button', { name, exact: true });
  const play = button('재생');
  const pause = button('일시정지');
  const stop = button('정지');
  const resume = button('이어 듣기');
  const started = Date.now();
  const audioResponse = page.waitForResponse((response) => response.url().endsWith(speechPath), { timeout: 240_000 });
  await button('소리 내어 읽기').click();
  await popup.getByRole('status').getByText('음성을 준비하는 중…').waitFor();
  const response = await audioResponse;
  assert.equal(response.status(), 200, response.status() === 200 ? '' : await response.text());
  assert.equal(response.headers()['content-type']?.split(';')[0], 'text/event-stream');
  const parts = [];
  let done = false;
  await page.waitForFunction(() => typeof window.speechEvents === 'string', undefined, { timeout: 240_000 });
  const rawEvents = await page.evaluate(() => window.speechEvents);
  const eventBody = new Response(rawEvents).body;
  for await (const data of readServerSentData(eventBody)) {
    const event = JSON.parse(data);
    assert.notEqual(event.type, 'error', event.code);
    if (event.type === 'audio') parts.push(Buffer.from(event.data, 'base64'));
    if (event.type === 'done') done = true;
  }
  assert.ok(done);
  const audio = Buffer.concat(parts);
  result.prepareMs = Date.now() - started;
  result.keepAlives = [...rawEvents.matchAll(/: keep-alive/g)].length;
  if (result.prepareMs > 17_000) assert.ok(result.keepAlives > 0);
  await writeFile(path.join(output, 'page.mp3'), audio);
  assert.ok(audio.length > 1024);
  if (await play.isVisible()) await play.click();
  await pause.waitFor();
  await page.waitForFunction(() => window.speechAudio?.currentTime >= .3);
  await pause.click();
  await resume.waitFor();
  const pausedAt = await page.evaluate(() => window.speechAudio.currentTime);
  assert.ok(pausedAt >= .3);
  assert.equal(await page.evaluate(() => window.speechAudio.paused), true);
  await popup.screenshot({ path: path.join(output, 'paused.png') });
  await resume.click();
  await page.waitForFunction(() => !window.speechAudio.paused);
  assert.ok(Math.abs((await page.evaluate(() => window.speechStarts.at(-1))) - pausedAt) < .03);
  await stop.click();
  await play.waitFor();
  assert.equal(await page.evaluate(() => window.speechAudio.currentTime), 0);
  await play.click();
  assert.equal(await page.evaluate(() => window.speechStarts.at(-1)), 0);
  await pause.waitFor();
  await pause.click();
  await stop.click();
  assert.equal(await page.evaluate(() => window.speechAudio.currentTime), 0);
  await play.click();
  await pause.waitFor();
  await button('다음 페이지').click();
  const nextPage = page.getByRole('dialog', { name: '2페이지 텍스트', exact: true });
  await nextPage.getByRole('button', { name: '소리 내어 읽기', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.speechAudio.getAttribute('src')), null);

  assert.deepEqual(requests.map(({ path: url }) => url), ['/v1/chat/completions', '/v1/audio/speech']);
  const selected = requests[1].input;
  assert.match(selected, /모터를 켜면/);
  assert.match(selected, /다음 날에도 같은 순서로 측정했습니다/);
  assert.doesNotMatch(selected, /표전용문구|그림전용문구|문서 머리말|^\s*#/m);
  result.pausedAt = pausedAt;
  result.replayStarts = await page.evaluate(() => window.speechStarts);
  result.audioBytes = audio.length;

  await page.route('**' + speechPath, (route) => {
    if (route.request().postDataJSON().pageIndex !== 1) return route.continue();
    return new Promise((resolve) => { page.once('close', () => { void route.abort().catch(() => undefined); resolve(); }); });
  });
  await nextPage.getByRole('button', { name: '소리 내어 읽기', exact: true }).click();
  await nextPage.getByRole('button', { name: '정지', exact: true }).click();
  await nextPage.getByRole('button', { name: '소리 내어 읽기', exact: true }).waitFor();
  await nextPage.getByRole('button', { name: '닫기', exact: true }).click();
  await nextPage.waitFor({ state: 'hidden' });
  assert.deepEqual(result.pageErrors, []);
  result.verdict = 'PASS';
} catch (error) {
  result.verdict = 'FAIL';
  result.error = String(error.stack ?? error);
  throw error;
} finally {
  await browser?.close();
  proxy.closeAllConnections();
  await new Promise((resolve) => proxy.close(resolve));
  if (id) await api('/api/settings/ai-servers/' + id, 'DELETE');
  await writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
}
