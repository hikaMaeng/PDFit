import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import sharp from 'sharp';
import task from '../dist/server/pdf-chunks/writeback.worker.js';
import { localPdfRevision } from '../dist/server/pdf-page-edit/localFile.js';
import { TaskWorkerPool } from '../dist/server/tasks/taskWorkerPool.js';

async function fixture(t, signed = false) {
  const booksRoot = await mkdtemp(join(tmpdir(), 'pdfit-writeback-'));
  t.after(() => rm(booksRoot, { recursive: true, force: true }));
  const path = join(booksRoot, 'book.pdf');
  const pdf = await PDFDocument.create();
  for (const width of [100, 200, 300]) pdf.addPage([width, 400]);
  if (signed) pdf.catalog.set(PDFName.of('Perms'), pdf.context.obj({}));
  await writeFile(path, await pdf.save());
  return { path, booksRoot, physicalRevision: localPdfRevision(await stat(path, { bigint: true })),
    operations: [{ page: 1, operation: 'right' }], pageCount: 3 };
}

test('replay uses current ordinals after deletion, saves once and leaves the original unpublished', async t => {
  const input = await fixture(t);
  const original = await readFile(input.path);
  const save = t.mock.method(PDFDocument.prototype, 'save');
  const image = await sharp({ create: { width: 4, height: 3, channels: 3, background: 'red' } }).png().toBuffer();
  const { bytes, digest } = await task.run({ ...input, operations: [
    { page: 1, operation: 'delete' },
    { page: 1, operation: 'right' },
    { page: 1, operation: 'insert-after' },
    { page: 2, operation: 'replace', image: image.toString('base64') },
    { page: 3, operation: 'left' },
  ] });
  assert.equal(save.mock.callCount(), 1);
  assert.equal(digest, createHash('sha256').update(bytes).digest('hex'));
  const edited = await PDFDocument.load(bytes);
  assert.deepEqual(edited.getPages().map(p => [p.getWidth(), p.getHeight(), p.getRotation().angle]),
    [[200, 400, 90], [400, 200, 0], [300, 400, 270]]);
  assert.ok(edited.getPage(1).node.Contents());
  assert.deepEqual(await readFile(input.path), original);
});

test('stale files, wrong counts, invalid replay and signed originals cannot produce a replacement', async t => {
  const input = await fixture(t);
  const original = await readFile(input.path);
  await assert.rejects(task.run({ ...input, physicalRevision: 'a'.repeat(64) }), { code: 'conflict' });
  await assert.rejects(task.run({ ...input, pageCount: 2 }), { code: 'conflict' });
  await assert.rejects(task.run({ ...input, booksRoot: join(input.booksRoot, 'other') }), { code: 'missing' });
  await assert.rejects(task.run({ ...input, operations: [{ page: 2, operation: 'replace' }] }), { code: 'image' });
  await assert.rejects(task.run({ ...input, operations: [{ page: 2, operation: 'unknown' }] }), { code: 'invalid' });
  await assert.rejects(task.run({ ...input, operations: Array(3).fill({ page: 1, operation: 'delete' }) }), { code: 'last-page' });
  await assert.rejects(task.run(await fixture(t, true)), { code: 'unsupported' });
  assert.deepEqual(await readFile(input.path), original);
});

test('a reused task worker handles multiple batches without registering a second message handler', async t => {
  const payload = await fixture(t);
  const pool = new TaskWorkerPool({ size: 1 });
  t.after(() => pool.close());
  const script = new URL('../dist/server/pdf-chunks/writeback.worker.js', import.meta.url).href;
  for (const [id, operation, angle] of [['a', 'left', 270], ['b', 'right', 90]]) {
    const outcome = await pool.run({ id, key: id, type: 'writeback', script, priority: 0, timeoutMs: 15_000, enqueuedAt: 0,
      payload: { ...payload, operations: [{ page: 1, operation }] } });
    assert.equal(outcome.ok, true, outcome.error?.message);
    const pdf = await PDFDocument.load(outcome.result.bytes);
    assert.equal(pdf.getPage(0).getRotation().angle, angle);
  }
});
