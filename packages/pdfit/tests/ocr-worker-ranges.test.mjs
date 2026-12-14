import assert from 'node:assert/strict';
import fs, { fstatSync } from 'node:fs';
import { mkdtemp, open, rmdir, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import * as pdf from 'pdfjs-dist/legacy/build/pdf.mjs';
import { withPdfFileRanges } from '../dist/server/ocr/pdfFileRanges.js';
import worker from '../dist/server/ocr/pdfPageTextTask.worker.js';

const options = { disableAutoFetch: true, disableStream: true, rangeChunkSize: 256 * 1024, verbosity: 0 };

// Spread readable page objects across the file so the old PDF.js path must open
// real range streams. No document content comes from outside this fixture.
function generatedPdf(text = true) {
  const pieces = [];
  let length = 0;
  const offsets = [0];
  const add = chunk => {
    const bytes = Buffer.from(chunk);
    pieces.push(bytes);
    length += bytes.length;
  };
  const object = (number, body) => {
    offsets[number] = length;
    add(`${number} 0 obj\n${body}\nendobj\n`);
  };
  const stream = (dict, data) => `<< ${dict} /Length ${Buffer.byteLength(data)} >>\nstream\n${data}\nendstream`;
  const count = 8;
  const spacer = '%' + '0'.repeat(320 * 1024) + '\n';
  add('%PDF-1.7\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> /XObject << ' +
    Array.from({ length: count }, (_, i) => `/I${i} ${i + 6} 0 R`).join(' ') + ' >> >> /Contents 5 0 R >>');
  add(spacer);
  object(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  add(spacer);
  object(5, stream('', (text ? 'BT /F1 12 Tf 10 100 Td (Verified range text) Tj ET ' : '') +
    Array.from({ length: count }, (_, i) => `q 10 0 0 10 ${10 + i * 12} 20 cm /I${i} Do Q`).join(' ')));
  for (let i = 0; i < count; i++) {
    add(spacer);
    object(i + 6, stream('/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8', 'abc'));
  }
  const xref = length;
  add(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1)) add(`${String(offset).padStart(10, '0')} 00000 n \n`);
  add(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(pieces);
}

async function fixture(t, text = true) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pdfit-ocr-ranges-'));
  const sourcePath = path.join(dir, 'ranges.pdf');
  await writeFile(sourcePath, generatedPdf(text));
  t.after(async () => {
    await unlink(sourcePath);
    await rmdir(dir);
  });
  return sourcePath;
}

test('page-text matches the file URL parser with no new range streams', { timeout: 10000 }, async t => {
  const sourcePath = await fixture(t);
  const originalStream = fs.createReadStream;
  const closed = [];
  let opened = 0;
  let active = 0;
  let peak = 0;
  fs.createReadStream = function (filename, streamOptions) {
    const stream = originalStream.call(this, filename, streamOptions);
    const target = filename instanceof URL ? fileURLToPath(filename) : filename;
    if (target === sourcePath) {
      let didOpen = false;
      stream.once('open', () => {
        didOpen = true;
        opened++;
        peak = Math.max(peak, ++active);
      });
      closed.push(new Promise(resolve => stream.once('close', () => {
        if (didOpen) active--;
        resolve();
      })));
    }
    return stream;
  };

  let baseline;
  let current;
  let oldMs = 0;
  let newMs = 0;
  try {
    const start = performance.now();
    // The full-page clip keeps the old file URL path with the same text/renderer.
    baseline = await worker.run({ sourcePath, pageIndex: 0, normalizedRect: { x: 0, y: 0, width: 1, height: 1 } });
    await Promise.all(closed);
    oldMs = performance.now() - start;
    assert.ok(opened > 1, 'the file URL baseline must open multiple range descriptors');
    assert.equal(active, 0);
    const baselineOpened = opened;
    const startNew = performance.now();
    current = await worker.run({ sourcePath, pageIndex: 0 });
    newMs = performance.now() - startNew;
    assert.equal(opened, baselineOpened);
  } finally {
    fs.createReadStream = originalStream;
  }
  assert.equal(current.text, 'Verified range text');
  assert.deepEqual(current, baseline);
  t.diagnostic(`fixture file URL opened ${opened} descriptors (peak ${peak}), worker uses one shared FD; first-run times ${oldMs.toFixed(1)}ms and ${newMs.toFixed(1)}ms`);
});

test('image-only page uses the same vision JPEG as the original reader', { timeout: 10000 }, async t => {
  const sourcePath = await fixture(t, false);
  const payload = { sourcePath, pageIndex: 0, render: { width: 300, quality: 85, skipEmptyPage: true } };
  const baseline = await worker.run({ ...payload, normalizedRect: { x: 0, y: 0, width: 1, height: 1 } });
  const current = await worker.run(payload);
  assert.equal(current.textLayer, 'none');
  assert.ok(current.image?.jpegBase64);
  assert.deepEqual(current, baseline);
});

test('one handle uses bounded reads and finishes short reads without changing bytes', { timeout: 10000 }, async t => {
  const sourcePath = await fixture(t);
  const handle = await open(sourcePath, 'r');
  let reads = 0;
  let active = 0;
  let peak = 0;
  let closes = 0;
  const actual = await withPdfFileRanges(pdf, {
    stat: handle.stat.bind(handle),
    async read(bytes, offset, length, position) {
      reads++;
      peak = Math.max(peak, ++active);
      try { return await handle.read(bytes, offset, Math.min(length, 64 * 1024), position); }
      finally { active--; }
    },
    async close() { closes++; await handle.close(); },
  }, options, async document => {
    const page = await document.getPage(1);
    await page.getOperatorList();
    return (await page.getTextContent()).items.map(item => item.str).join(' ');
  });
  assert.equal(actual, 'Verified range text');
  assert.ok(reads > 2);
  assert.ok(peak <= 2);
  assert.equal(closes, 1);
  assert.equal(handle.fd, -1);
});

test('range read errors, premature EOF and cancellation reject and close the PDF', { timeout: 10000 }, async t => {
  const sourcePath = await fixture(t);
  for (const mode of ['read error', 'unexpected EOF', 'abort']) {
    const handle = await open(sourcePath, 'r');
    const controller = new AbortController();
    const failure = new Error(mode);
    let reads = 0;
    await assert.rejects(withPdfFileRanges(pdf, {
      stat: handle.stat.bind(handle),
      async read(bytes, offset, length, position) {
        reads++;
        if (mode === 'read error') throw failure;
        if (mode === 'unexpected EOF') return { bytesRead: 0, buffer: bytes };
        controller.abort(failure);
        return handle.read(bytes, offset, length, position);
      },
      close: handle.close.bind(handle),
    }, options, async () => assert.fail('a broken range must not produce a document'), controller.signal),
    mode === 'unexpected EOF' ? /PDF ended while reading/ : error => error === failure);
    assert.ok(reads > 0);
    assert.equal(handle.fd, -1, mode);
  }
});

test('terminating the task worker closes the descriptor of an unfinished PDF.js range', { timeout: 10000 }, async t => {
  const sourcePath = await fixture(t);
  const helperUrl = new URL('../dist/server/ocr/pdfFileRanges.js', import.meta.url).href;
  const pdfUrl = import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs');
  const workerThread = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const { open } = require('node:fs/promises');
    parentPort.on('message', () => {});
    (async () => {
      const pdf = await import(workerData.pdfUrl);
      const { withPdfFileRanges } = await import(workerData.helperUrl);
      const handle = await open(workerData.sourcePath, 'r');
      await withPdfFileRanges(pdf, {
        stat: handle.stat.bind(handle),
        read() {
          parentPort.postMessage({ fd: handle.fd });
          return new Promise(() => {});
        },
        close: handle.close.bind(handle),
      }, workerData.options, () => { throw new Error('Unexpected completed PDF document'); });
    })().catch(error => { throw error; });
  `, { eval: true, workerData: { sourcePath, helperUrl, pdfUrl, options } });
  t.after(() => workerThread.terminate());
  const { fd } = await new Promise((resolve, reject) => {
    workerThread.once('message', resolve);
    workerThread.once('error', reject);
    workerThread.once('exit', code => reject(new Error(`PDF worker exited before range request: ${code}`)));
  });
  assert.ok(fstatSync(fd).size > 512 * 1024);
  await workerThread.terminate();
  assert.throws(() => fstatSync(fd), { code: 'EBADF' });
});
