import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const origin = process.env.PDFIT_TEST_ORIGIN ?? 'http://127.0.0.1:15203';
const output = process.env.PDFIT_TEST_OUTPUT;
assert.ok(output, 'Set PDFIT_TEST_OUTPUT to an evidence directory.');
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const compose = (...args) => docker('compose', '--profile', 'standalone', ...args);
const container = compose('ps', '-q', 'pdfit');
assert.ok(container, 'The Free container must be running.');
assert.equal(docker('inspect', '-f', '{{.State.Health.Status}}', container), 'healthy');
const mountTypes = JSON.parse(docker('inspect', '-f', '{{json .Mounts}}', container));
assert.ok(mountTypes.some((mount) => mount.Destination === '/app/data/books'));
assert.ok(!mountTypes.some((mount) => '/var/cache/pdfit/pdf-files'.startsWith(mount.Destination)));

const folder = 'PdfCacheFixture-' + randomUUID().slice(0, 8);
const folders = origin + '/api/folders';
const files = `${folders}/${folder}/files`;
const file = (name) => `${files}/${name}`;
const sampleCount = 12;
const rangeLength = 256 * 1024;
const range = 'bytes=0-' + (rangeLength - 1);
const samples = { miss: [], disk: [], memory: [] };
const steps = [];
const record = (message) => { steps.push(message); console.log(message); };

async function expect(response, status) {
  assert.equal(response.status, status, response.status === status ? response.url : await response.text());
  return response;
}
async function makePdf(text) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  page.drawText(text, { x: 57, y: 710, size: 24, font: await pdf.embedFont(StandardFonts.Helvetica) });
  await pdf.attach(randomBytes(2 * 1024 * 1024), 'padding.bin');
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}
async function headRange(name, bytes, expectedTier, measure = true) {
  const start = performance.now();
  const response = await expect(await fetch(file(name), { headers: { Range: range } }), 206);
  const firstHeadersMs = performance.now() - start;
  const actual = Buffer.from(await response.arrayBuffer());
  const totalMs = performance.now() - start;
  assert.equal(response.headers.get('Content-Range'), `bytes 0-${rangeLength - 1}/${bytes.length}`);
  assert.deepEqual(actual, bytes.subarray(0, rangeLength));
  const tier = response.headers.get('X-Pdfit-Cache');
  if (expectedTier) assert.equal(tier, expectedTier);
  if (measure) samples[tier].push({ firstHeadersMs, totalMs });
  return tier;
}
async function warm(name, bytes) {
  for (let i = 0; i < 100; i++) {
    if (await headRange(name, bytes, undefined, false) === 'memory') return;
    await delay(80);
  }
  assert.fail('Could not warm ' + name);
}
async function movedOnDisk(from, to) {
  const root = docker('exec', container, 'printenv', 'BOOKS_ROOT');
  for (let i = 0; i < 50; i++) {
    try {
      docker('exec', container, 'test', '-f', `${root}/${folder}/${to}`);
      try { docker('exec', container, 'test', '-e', `${root}/${folder}/${from}`); }
      catch (error) { if (error.status === 1) return; throw error; }
    } catch (error) { if (error.status !== 1) throw error; }
    await delay(150);
  }
  assert.fail('The worker did not move the test PDF');
}
function summarize(values) {
  const percentile = (field, fraction) => {
    const sorted = values.map((item) => item[field]).sort((a, b) => a - b);
    return Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(2));
  };
  return { n: values.length, headersP50: percentile('firstHeadersMs', .50), headersP95: percentile('firstHeadersMs', .95),
    rangeP50: percentile('totalMs', .50), rangeP95: percentile('totalMs', .95) };
}

await mkdir(output, { recursive: true });
const bytes = await makePdf('PDFit cache fixture');
const names = Array.from({ length: sampleCount }, (_, index) => `fixture-${index}.pdf`);
const last = names.at(-1);
const unopened = 'viewer-original.pdf';
let browser;
let created = false;
try {
  await expect(await fetch(folders, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: folder }) }), 200);
  created = true;
  const upload = new FormData();
  for (const name of [...names, unopened]) upload.append('files', new Blob([bytes], { type: 'application/pdf' }), name);
  await expect(await fetch(files, { method: 'POST', body: upload }), 200);

  for (const name of names) await headRange(name, bytes, 'miss');
  await warm(last, bytes);
  for (let i = 0; i < sampleCount; i++) await headRange(last, bytes, 'memory');
  for (const name of names.slice(0, -2)) await headRange(name, bytes, 'disk');
  record('SMB original, disk and memory returned matching 256 KiB ranges.');

  await warm(last, bytes);
  const renamed = 'renamed.pdf';
  await expect(await fetch(folders + '/files/rename', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder, filename: last, newName: renamed }),
  }), 200);
  await movedOnDisk(last, renamed);
  await headRange(renamed, bytes, 'memory', false);
  assert.equal((await fetch(file(last))).status, 404);
  record('The renamed PDF hit memory after the SMB worker moved the original.');

  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu'], headless: true });
  const context = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  async function openViewer(name, tier, label) {
    const pdfPath = new URL(file(name)).pathname;
    const pdfBody = page.waitForResponse((response) => new URL(response.url()).pathname === pdfPath &&
      response.request().method() === 'GET' && !response.request().headers().range && response.status() === 200);
    void pdfBody.catch(() => undefined);
    const started = performance.now();
    try {
      await page.goto(`${origin}/viewer/${folder}/${name}?page=1`, { waitUntil: 'domcontentloaded' });
      const response = await pdfBody;
      assert.equal(response.headers()['x-pdfit-cache'], tier);
      await page.getByRole('status', { name: 'viewer status' })
        .filter({ hasText: /Backend: webgpu · Quality: detail · Pages: 1 \/ 1 · 100%/ }).waitFor({ state: 'attached' });
      await page.locator('canvas').filter({ visible: true }).first().waitFor();
      const viewerMs = Math.round(performance.now() - started);
      const header = page.locator('main > header');
      const icon = header.getByRole('img', { name: label, exact: true });
      await icon.waitFor();
      const [iconBox, headerBox] = await Promise.all([icon.boundingBox(), header.boundingBox()]);
      const rightGap = headerBox.x + headerBox.width - iconBox.x - iconBox.width;
      assert.ok(rightGap >= 0 && rightGap <= 24, `Unexpected gap at right edge: ${rightGap}`);
      await icon.focus();
      await page.getByRole('tooltip').filter({ hasText: label }).waitFor();
      await page.screenshot({ path: path.join(output, `viewer-${tier}.png`) });
      record(`Chromium displayed ${tier} at the right edge, matching the PDF response (${viewerMs} ms).`);
      return viewerMs;
    } catch (error) {
      await page.screenshot({ path: path.join(output, `viewer-${tier}-failure.png`) });
      console.error((await page.locator('body').innerText()).slice(0, 4000), pageErrors);
      throw error;
    }
  }
  const viewerMs = await openViewer(renamed, 'memory', '인메모리 캐시에서 PDF를 읽음');
  await openViewer(unopened, 'miss', '원본 파일에서 PDF를 읽음');
  await warm(names[1], bytes);
  await warm(names[2], bytes);
  await openViewer(names[0], 'disk', 'Docker 디스크 캐시에서 PDF를 읽음');
  assert.deepEqual(pageErrors, []);
  await context.close();
  await browser.close();
  browser = undefined;

  const replacement = await makePdf('PDFit replaced fixture');
  const replace = new FormData();
  replace.append('files', new Blob([replacement], { type: 'application/pdf' }), renamed);
  await expect(await fetch(files, { method: 'POST', body: replace }), 200);
  await headRange(renamed, replacement, 'miss', false);
  await warm(renamed, replacement);
  await expect(await fetch(file(renamed), { method: 'DELETE' }), 200);
  await expect(await fetch(file(renamed), { headers: { Range: range } }), 404);
  record('Overwrite served the replacement bytes. Accepted deletion returned 404.');

  if (process.argv.includes('--restart')) {
    assert.ok(docker('exec', container, 'ls', '-A', '/var/cache/pdfit/pdf-files'));
    compose('restart', 'pdfit');
    assert.equal(compose('ps', '-q', 'pdfit'), container);
    for (let i = 0; i < 75; i++) {
      if (docker('inspect', '-f', '{{.State.Health.Status}}', container) === 'healthy') break;
      await delay(1000);
    }
    assert.equal(docker('inspect', '-f', '{{.State.Health.Status}}', container), 'healthy');
    assert.equal(docker('exec', container, 'ls', '-A', '/var/cache/pdfit/pdf-files'), '');
    await headRange(names[0], bytes, 'miss', false);
    record('Restart retained the container ID, emptied the disk directory and returned a cache miss.');
  }

  const results = { origin, bytes: bytes.length, rangeLength, viewerMs, container,
    milliseconds: Object.fromEntries(Object.entries(samples).map(([tier, values]) => [tier, summarize(values)])), steps };
  console.log(JSON.stringify(results, null, 2));
  await writeFile(path.join(output, 'result.json'), JSON.stringify(results, null, 2) + '\n');
} finally {
  await browser?.close();
  if (created) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const response = await fetch(`${folders}/${folder}`, { method: 'DELETE' });
      if (response.ok) { created = false; break; }
      if (response.status !== 409 && response.status !== 503) throw new Error(await response.text());
      await delay(300);
    }
    assert.equal(created, false, `Fixture cleanup did not finish for ${folder}`);
  }
}
