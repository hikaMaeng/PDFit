import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import { buildPdf } from '../../../packages/pdfit/tests/fixtures/pdfFixture.mjs';
import { readServerSentData } from '../../../packages/pdfit/dist/common/protocol/server-sent-data.js';

const origin = process.env.PDFIT_TRANSLATION_TEST_ORIGIN;
const output = process.env.PDFIT_TRANSLATION_TEST_OUTPUT;
assert.ok(origin && output, 'Set PDFIT_TRANSLATION_TEST_ORIGIN to an isolated Free runtime and PDFIT_TRANSLATION_TEST_OUTPUT to an evidence directory.');
await mkdir(output, { recursive: true });

const folder = `Translation-${randomUUID().slice(0, 8)}`;
const book = { folder, filename: 'Translation.pdf' };
const anotherBook = { folder, filename: 'Defaults.pdf' };
const folderPath = `/api/folders/${folder}`;
const route = '/api/page-translation';
const ocrRoute = '/api/ocr/page';
const viewer = `/viewer/${folder}/${book.filename}?page=1`;
const original = 'First page original text';
const manual = '## A note\nKeep **this** phrase.\n';
const firstChunk = '## 첫 페이지\n\n';
const lastChunk = '**번역 본문**\n\n- 항목 하나\n- 항목 둘';
const steps = [];
const pageErrors = [];
const consoleErrors = [];
const editConflictLogs = [];
const modelRequests = [];
let release;
let hold = new Promise((resolve) => { release = resolve; });
let fail = false;
let serverId;
let browser;
let context;
let folderCreated = false;

const json = (method, body, headers = {}) => ({ method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
async function api(route, init, expected = 200) {
  const response = await fetch(origin + route, init);
  assert.equal(response.status, expected, response.status === expected ? route : await response.text());
  return response;
}
const saved = async (page, target = book) => (await api(`${route}?${new URLSearchParams({ ...target, page })}`)).json();
const frame = (content, finish_reason = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason }] })}\n\n`;
const model = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString());
  if (payload.messages?.length < 2) {
    res.writeHead(200, { 'Content-Type': payload.stream ? 'text/event-stream' : 'application/json' });
    res.end(payload.stream ? frame('ready', 'stop') + 'data: [DONE]\n\n'
      : JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ready' }, finish_reason: 'stop' }] }));
    return;
  }
  modelRequests.push(payload);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  if (fail) { res.end(frame('Incomplete replacement')); return; }
  const text = payload.messages[1].content;
  res.write(frame(text === manual ? '## Note traduite\n\n' : firstChunk));
  if (hold) { await hold; hold = null; }
  res.end(frame(text === manual ? '**Phrase traduite**' : lastChunk, 'stop') + 'data: [DONE]\n\n');
});
model.listen(0, '0.0.0.0');
await once(model, 'listening');

try {
  assert.deepEqual(await (await api('/api/settings/ai-servers')).json(), []);
  await api('/api/folders', json('POST', { name: folder }));
  folderCreated = true;
  for (const target of [book, anotherBook]) {
    const pdf = buildPdf({ labels: [original, 'Second page original text', 'Third page original text'] });
    const form = new FormData();
    form.set('files', new Blob([pdf], { type: 'application/pdf' }), target.filename);
    await api(`${folderPath}/files`, { method: 'POST', body: form });
  }
  const { id } = await (await api('/api/settings/ai-servers', json('POST', { name: 'Translation fixture',
    url: `http://host.docker.internal:${model.address().port}/v1`, models: { llm: 'translation-fixture' }, ocrConcurrency: 1 }), 201)).json();
  serverId = id;
  assert.deepEqual(await saved(1), { languages: { source: 'en', target: 'ko' }, translation: null });
  const modelEvents = async (page, input, revision) => {
    const response = await api(route, json('POST', { ...book, page, languages: { source: 'en', target: 'ko' }, input },
      revision ? { 'X-Pdfit-Page-Revision': revision } : {}));
    const events = [];
    for await (const data of readServerSentData(response.body)) events.push(JSON.parse(data));
    return events;
  };
  assert.deepEqual(await modelEvents(1, { mode: 'ocr' }), [{ type: 'error', error: 'ocr_required' }]);
  await api(route, json('POST', { ...book, page: 1, languages: { source: 'en', target: 'ko' }, input: { mode: 'manual', text: '  ' } }), 400);

  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu'] });
  const newContext = async (width = 1280) => {
    const next = await browser.newContext({ locale: 'ko-KR', viewport: { width, height: 880 }, colorScheme: 'dark' });
    await next.addInitScript(() => { localStorage.setItem('pdfit.language', 'ko'); localStorage.setItem('pdfit.color-mode', 'dark'); });
    return next;
  };
  context = await newContext();
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const failure = message.text();
    if (message.location().url.startsWith(origin + route + '?') && /status of 409/.test(failure)) editConflictLogs.push(failure);
    else consoleErrors.push(failure);
  });
  const trigger = page.getByRole('button', { name: '번역', exact: true });
  const popup = page.getByRole('dialog', { name: '번역', exact: true });
  const button = (name) => popup.getByRole('button', { name, exact: true });
  const source = popup.getByRole('combobox', { name: '출발 언어' });
  const target = popup.getByRole('combobox', { name: '도착 언어' });
  const draft = popup.getByRole('textbox', { name: '번역할 원문' });
  const result = popup.getByTestId('page-translation-result');
  const toolbar = page.getByRole('toolbar', { name: 'viewer controls' });
  const viewerPage = page.getByTestId('viewer-page-indicator').getByRole('textbox');
  const waitForViewerPage = (number) => page.waitForFunction((expected) =>
    document.querySelector('[data-testid="viewer-page-indicator"] input')?.value === expected, String(number));
  const shot = (name) => page.screenshot({ path: path.join(output, `${name}.png`) });
  await page.goto(origin + viewer);
  await trigger.click();
  assert.ok(await page.getByTestId('page-translation-open').evaluate((element) => element.nextElementSibling?.getAttribute('data-testid') === 'page-ocr-open'));
  await popup.getByRole('heading', { name: '번역', exact: true }).waitFor();
  assert.equal(await popup.getAttribute('aria-modal'), 'false');
  assert.equal(await source.inputValue(), 'en');
  assert.equal(await target.inputValue(), 'ko');
  assert.equal(await button('번역').isDisabled(), true);
  assert.equal(await draft.count(), 0);
  await button('OCR하기').click();
  await popup.getByRole('radio', { name: 'OCR', checked: true }).waitFor();
  await popup.getByRole('button', { name: '번역', exact: true, disabled: false }).waitFor();
  await button('번역').click();
  await result.getByRole('heading', { name: '첫 페이지' }).waitFor();
  assert.equal(await result.getByText('번역 본문').count(), 0);
  assert.equal((await saved(1)).translation, null);
  assert.deepEqual(await modelEvents(1, { mode: 'ocr' }), [{ type: 'error', error: 'busy' }]);
  await shot('streaming');
  await button('다음 페이지').click();
  const manualRadio = popup.getByRole('radio', { name: '직접 입력' });
  await popup.getByText('직접 입력', { exact: true }).click();
  assert.equal(await manualRadio.isChecked(), true);
  await draft.fill('  ');
  assert.equal(await button('번역').isDisabled(), true);
  release();
  assert.equal(await result.count(), 0);
  await button('이전 페이지').click();
  await result.getByText('번역 본문', { exact: true }).waitFor();
  assert.equal(await result.getByText('번역 본문', { exact: true }).evaluate((element) => element.tagName), 'STRONG');
  assert.equal(await result.getByRole('listitem').count(), 2);
  assert.equal(modelRequests[0].messages[1].content, original);
  assert.match(modelRequests[0].messages[0].content, /from English into Korean/);
  steps.push('OCR before translation, visible partial SSE, completion save and page isolation');

  await button('다음 페이지').click();
  await button('뷰어에서 2페이지로 이동').click();
  await waitForViewerPage(2);
  const languageWrites = [page.waitForResponse((response) => response.url().includes(`${route}/languages`) && response.request().postDataJSON().field === 'source'),
    page.waitForResponse((response) => response.url().includes(`${route}/languages`) && response.request().postDataJSON().field === 'target')];
  await source.selectOption('ja');
  await target.selectOption('fr');
  assert.ok((await Promise.all(languageWrites)).every((response) => response.ok()));
  await draft.fill(manual);
  await button('번역').click();
  await result.getByText('Phrase traduite').waitFor();
  await popup.getByRole('status').waitFor({ state: 'hidden' });
  const storedManual = await saved(2);
  assert.deepEqual(storedManual.translation.input, { mode: 'manual', text: manual });
  assert.deepEqual(storedManual.languages, { source: 'ja', target: 'fr' });
  assert.match(modelRequests[1].messages[0].content, /from Japanese into French/);
  assert.deepEqual(await saved(1, anotherBook), { languages: { source: 'en', target: 'ko' }, translation: null });
  const unsaved = 'Keep this unsaved translation input';
  await draft.fill(unsaved);
  const preferencePath = `${route}/languages?${new URLSearchParams(book)}`;
  const waitForTarget = (value) => page.waitForFunction((code) =>
    document.querySelector('select[aria-label="도착 언어"]')?.value === code, value);
  await api(preferencePath, json('PUT', { field: 'target', language: 'pt' }));
  await waitForTarget('pt');
  const refreshed = page.waitForResponse((response) => response.url().includes(`${route}?`)
    && response.request().method() === 'GET' && response.ok());
  await button('새로고침').click();
  await refreshed;
  assert.equal(await draft.inputValue(), unsaved);
  await api(preferencePath, json('PUT', { field: 'target', language: 'fr' }));
  await waitForTarget('fr');
  await draft.fill(manual);
  steps.push('Open translation reflects a server language change and refresh keeps manual input');
  fail = true;
  await button('번역').click();
  await popup.getByRole('alert').filter({ hasText: '번역에 실패했습니다' }).waitFor();
  assert.equal(await result.getByText('Phrase traduite').count(), 1);
  assert.deepEqual(await saved(2), storedManual);
  fail = false;
  steps.push('Per-book preference and manual persistence, interrupted SSE preserves the previous result');

  await button('이전 페이지').click();
  await result.getByText('번역 본문', { exact: true }).waitFor();
  assert.equal(await viewerPage.inputValue(), '2');
  await toolbar.getByRole('button', { name: '다음 페이지', exact: true }).click();
  await waitForViewerPage(3);
  await button('뷰어에서 3페이지로 이동').waitFor();
  assert.equal(await result.count(), 0);
  await toolbar.getByRole('button', { name: '이전 페이지', exact: true }).click();
  await waitForViewerPage(2);
  await result.getByText('Phrase traduite').waitFor();
  await shot('follows-viewer');
  steps.push('Popup arrows leave the viewer in place and viewer navigation brings the open popup to the same page');

  const cached = await (await api(`${ocrRoute}?${new URLSearchParams({ ...book, pageIndex: 0 })}`)).json();
  const fileEdit = `${folderPath}/files/${book.filename}/page-edit`;
  const revision = (await (await api(fileEdit)).json()).revision;
  await api(ocrRoute, json('PUT', { ...book, pageIndex: 0, revision: cached.revision, text: '' }, { 'X-Pdfit-Page-Revision': revision }));
  const fresh = await newContext(375);
  try {
    const reopened = await fresh.newPage();
    reopened.on('pageerror', (error) => pageErrors.push(error.message));
    await reopened.goto(origin + viewer.replace('page=1', 'page=2'));
    await reopened.getByTestId('page-translation-open').click();
    const dialog = reopened.getByRole('dialog', { name: '번역' });
    await dialog.getByRole('radio', { name: '직접 입력', checked: true }).waitFor();
    assert.equal(await dialog.getByRole('textbox', { name: '번역할 원문' }).inputValue(), manual);
    assert.equal(await dialog.getByRole('combobox', { name: '출발 언어' }).inputValue(), 'ja');
    assert.equal(await dialog.getByRole('combobox', { name: '도착 언어' }).inputValue(), 'fr');
    await dialog.getByText('Phrase traduite').waitFor();
    await reopened.screenshot({ path: path.join(output, 'manual-restored-mobile.png') });
    await dialog.getByRole('button', { name: '이전 페이지' }).click();
    await dialog.getByText('번역 본문', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'OCR하기', disabled: false }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: '번역', exact: true }).isDisabled(), true);
    assert.equal(await dialog.getByText('Phrase traduite').count(), 0);
    await reopened.screenshot({ path: path.join(output, 'ocr-cleared-mobile.png') });
    const bounds = await dialog.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 375);
    await dialog.getByRole('button', { name: 'OCR하기', exact: true }).click();
    await dialog.getByRole('radio', { name: 'OCR', checked: true }).waitFor();
    await dialog.getByRole('button', { name: '번역', exact: true, disabled: false }).waitFor();
    assert.equal(await dialog.getByText('번역 본문', { exact: true }).count(), 1);
    await dialog.getByRole('button', { name: '닫기', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await reopened.getByTestId('page-translation-open').evaluate((element) => document.activeElement === element), true);
  } finally { await fresh.close(); }
  steps.push('New browser restores the saved mode, source and result; clearing OCR leaves saved Markdown visible');

  const removePage = new FormData();
  for (const [key, value] of Object.entries({ revision, operation: 'delete', page: '1' })) removePage.set(key, value);
  await api(fileEdit, { method: 'PATCH', body: removePage });
  assert.deepEqual(await saved(1), storedManual);
  assert.equal((await saved(2)).translation, null);
  steps.push('Deleting a physical PDF page removes its translation and shifts the following one');

  const editButton = button('수정');
  const done = button('완료');
  const editor = popup.getByRole('textbox', { name: '번역 결과' });
  const modelCallsBeforeEditing = modelRequests.length;
  await page.goto(origin + viewer);
  await page.getByTestId('page-translation-open').click();
  await result.getByText('Phrase traduite').waitFor();
  const inputs = popup.getByRole('radiogroup', { name: '번역 원문 선택' });
  assert.equal(await inputs.getByRole('radio', { name: 'OCR', exact: true }).count(), 1);
  assert.equal(await inputs.getByRole('radio', { name: '직접 입력', checked: true }).count(), 1);
  assert.equal(await inputs.getByRole('button', { name: '번역', exact: true }).count(), 0);
  assert.ok((await editButton.boundingBox()).x > (await button('번역').boundingBox()).x);
  await shot('result-view');

  await editButton.click();
  assert.equal(await editor.inputValue(), storedManual.translation.markdown);
  assert.equal(await editButton.count(), 0);
  await editor.fill('Cancel this draft');
  await button('취소').click();
  await result.getByText('Phrase traduite').waitFor();
  assert.deepEqual(await saved(1), storedManual);

  const amended = '## 고친 번역\n\n**직접 수정한 문장**';
  await editButton.click();
  await editor.fill(amended);
  await shot('result-editing');
  await done.click();
  await result.getByRole('heading', { name: '고친 번역' }).waitFor();
  assert.deepEqual((await saved(1)).translation, { ...storedManual.translation, markdown: amended });
  steps.push('Source options are radios, result editing cancels or replaces the Markdown and keeps its original source');

  await button('다음 페이지').click();
  await editButton.click();
  assert.equal(await editor.inputValue(), '');
  assert.ok(await done.isDisabled());
  const custom = '## 새 번역\n\n원문 선택 없이 작성한 결과';
  const editRoute = route + '?' + new URLSearchParams({ ...book, page: 2 });
  const currentRevision = (await (await api(fileEdit)).json()).revision;
  const revisionHeader = { 'X-Pdfit-Page-Revision': currentRevision };
  await editor.fill(custom);
  await done.click();
  await result.getByRole('heading', { name: '새 번역' }).waitFor();
  assert.deepEqual((await saved(2)).translation, { input: null, languages: storedManual.languages, markdown: custom });
  await editButton.click();
  await editor.fill('Unsaved local draft');
  await api(editRoute, json('PATCH', { markdown: 'External result', previousMarkdown: custom }, revisionHeader));
  const conflict = page.waitForResponse((response) => response.url() === origin + editRoute && response.request().method() === 'PATCH');
  await done.click();
  const conflictResponse = await conflict;
  assert.equal(conflictResponse.status(), 409);
  assert.deepEqual(await conflictResponse.json(), { code: 'result_changed' });
  await popup.getByRole('alert').filter({ hasText: '저장된 번역이 바뀌었습니다.' }).waitFor();
  assert.equal(await editor.inputValue(), 'Unsaved local draft');
  assert.equal((await saved(2)).translation.markdown, 'External result');
  await button('취소').click();
  await result.getByText('External result').waitFor();
  await editButton.click();
  await editor.fill(custom);
  await done.click();
  await result.getByRole('heading', { name: '새 번역' }).waitFor();
  assert.deepEqual((await saved(2)).translation, { input: null, languages: storedManual.languages, markdown: custom });
  assert.equal(modelRequests.length, modelCallsBeforeEditing);
  await page.reload();
  await page.getByTestId('page-translation-open').click();
  await result.getByRole('heading', { name: '고친 번역' }).waitFor();
  await button('다음 페이지').click();
  await result.getByRole('heading', { name: '새 번역' }).waitFor();
  steps.push('A blank page can be edited without a model and persists after reload; a competing save preserves the draft and the newer result');

  const editPhone = await newContext(375);
  try {
    const mobilePage = await editPhone.newPage();
    await mobilePage.goto(origin + viewer.replace('page=1', 'page=2'));
    await mobilePage.getByTestId('page-translation-open').click();
    const mobileDialog = mobilePage.getByRole('dialog', { name: '번역' });
    await mobileDialog.getByRole('button', { name: '수정', exact: true }).click();
    const mobileEditor = mobileDialog.getByRole('textbox', { name: '번역 결과' });
    assert.equal(await mobileEditor.inputValue(), custom);
    for (const control of [mobileEditor, mobileDialog.getByRole('button', { name: '완료', exact: true }),
      mobileDialog.getByRole('button', { name: '취소', exact: true })]) {
      const bounds = await control.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 375);
    }
    await mobilePage.screenshot({ path: path.join(output, 'result-editing-mobile.png') });
  } finally { await editPhone.close(); }
  steps.push('The result editor and both edit actions fit the mobile popup');

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
  assert.equal(editConflictLogs.length, 1);
} catch (error) {
  await context?.pages()[0]?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => undefined);
  throw error;
} finally {
  release();
  await context?.tracing.stop({ path: path.join(output, 'trace.zip') });
  await browser?.close();
  model.closeAllConnections();
  await new Promise((resolve) => model.close(resolve));
  if (serverId) await api(`/api/settings/ai-servers/${serverId}`, { method: 'DELETE' });
  if (folderCreated) await api(folderPath, { method: 'DELETE' });
  await writeFile(path.join(output, 'result.json'), JSON.stringify({ origin, viewer, steps, pageErrors, consoleErrors, editConflictLogs,
    modelCalls: modelRequests.length }, null, 2));
}
for (const step of steps) console.log(`PASS ${step}`);
