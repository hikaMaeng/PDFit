import assert from 'node:assert/strict';
import { mkdtemp, open, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPdfPreviewRenderer } from '../dist/server/pdf-preview/service.js';

function pdf(fillerBytes) {
  const filler = Buffer.alloc(fillerBytes, 0x20);
  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets = [0];
  function object(...chunks) {
    offsets.push(parts.reduce((length, part) => length + part.length, 0));
    for (const chunk of [String(offsets.length - 1) + ' 0 obj\n', ...chunks, '\nendobj\n']) {
      parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
  }
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>');
  object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 150] >>');
  object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 150 100] >>');
  object('<< /Length ' + filler.length + ' >>\nstream\n', filler, '\nendstream');
  const xref = parts.reduce((length, part) => length + part.length, 0);
  parts.push(Buffer.from('xref\n0 6\n0000000000 65535 f \n' +
    offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'));
  return Buffer.concat(parts);
}

test('renders requested pages below and above the former size cutoff', async t => {
  for (const fillerBytes of [0, 32 * 1024 * 1024]) {
    await t.test(`renders with ${fillerBytes} padding bytes and rejects an overlapping request`, async () => {
      await checkTransferredPreview(fillerBytes);
    });
  }
});

async function checkTransferredPreview(fillerBytes) {
  const dir = await mkdtemp(join(tmpdir(), 'pdfit-preview-'));
  const path = join(dir, 'fixture.pdf');
  const source = pdf(fillerBytes);
  try {
    await writeFile(path, source);
    const render = createPdfPreviewRenderer();
    const signal = new AbortController().signal;
    const input = await open(path, 'r');
    const pending = render(async () => ({ handle: input, size: source.length, page: 2 }), signal);
    assert.equal(await render(async () => assert.fail('should not open another file'), signal), null);
    const result = await pending;
    assert.ok(result);
    assert.equal(input.fd, -1);
    assert.equal(result.page, 2);
    assert.equal(result.pageCount, 2);
    assert.ok(result.width > result.height);
    assert.equal(result.widthPoints, 150);
    assert.equal(result.heightPoints, 100);
    assert.deepEqual([...result.jpeg.subarray(0, 2)], [0xff, 0xd8]);
  } finally {
    await unlink(path);
    await rmdir(dir);
  }
}
