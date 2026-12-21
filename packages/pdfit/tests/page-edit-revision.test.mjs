import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPageEditCoordinator } from '../dist/server/pdf-page-edit/coordinator.js';
import { catalogRevision, localPdfRevision, matchesFileRevision, readLocalPdf } from '../dist/server/pdf-page-edit/localFile.js';

const legacy = (s, dev) => createHash('sha256').update(`${dev}:${s.ino}:${s.size}:${s.mtimeNs}`).digest('hex');
const linux = { skip: process.platform !== 'linux' };

test('CIFS remount keeps the file revision and accepts old edit records', linux, () => {
  const before = { dev: 144n, ino: 876n, size: 756n, mtimeNs: 1234567890123n };
  const after = { ...before, dev: 103n };
  const old = legacy(before, before.dev);
  assert.equal(localPdfRevision(after), localPdfRevision(before));
  assert.equal(localPdfRevision({ ...after, dev: 0x100002n }), localPdfRevision(before));
  assert.ok(matchesFileRevision(after, old));
  for (const field of ['ino', 'size', 'mtimeNs']) {
    const changed = { ...after, [field]: before[field] + 1n };
    assert.equal(matchesFileRevision(changed, old), false);
    assert.equal(matchesFileRevision(changed, localPdfRevision(before)), false);
  }
  assert.equal(matchesFileRevision({ ...after, dev: 0x801n }, old), false);
  assert.notEqual(localPdfRevision({ ...after, dev: 0x801n }), localPdfRevision({ ...after, dev: 0x802n }));
});

test('save publishes the viewer revision and rejects a second save from the same tab snapshot', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pdfit-revision-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'book.pdf');
  await writeFile(file, 'original');
  const s = await stat(file, { bigint: true });
  const volume = { run: fn => fn() };
  const book = { folder: 'test', filename: 'book.pdf' };
  const version = catalogRevision(Number(s.size), Math.round(Number(s.mtimeNs) / 1e6));
  assert.equal(String(await readLocalPdf(volume, file, version)), 'original');
  const prior = process.platform === 'linux' && s.dev < 256n ? legacy(s, 144n) : version;
  assert.equal(String(await readLocalPdf(volume, file, prior)), 'original');
  const events = [];
  const journal = { pending: async () => null, begin() {}, complete() {}, cleanAssets() {} };
  const edits = createPageEditCoordinator({ volume, getFilePath: () => file }, journal, () => undefined, e => events.push(e));
  const change = { operation: 'delete', page: 122, pageCount: 122 };
  const revision = await edits.save(book, prior, Buffer.from('edited'), change);
  assert.deepEqual(events, [{ ...book, previousRevision: prior, revision, change }]);
  assert.equal(String(await readLocalPdf(volume, file, revision)), 'edited');
  await assert.rejects(edits.save(book, prior, Buffer.from('stale'), change), { code: 'conflict' });
  assert.equal(String(await readFile(file)), 'edited');
});

test('recovery discards an unpublished edit from a previous mount', linux, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pdfit-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'book.pdf');
  await writeFile(file, 'original');
  const s = await stat(file, { bigint: true });
  const book = { folder: 'test', filename: 'book.pdf' };
  const entry = { book, staged: '.pdfit-upload-old.part', previous: { revision: legacy(s, 144n) } };
  const discarded = [];
  const journal = { pending: async () => entry, discard: e => discarded.push(e) };
  const edits = createPageEditCoordinator({ volume: { run: fn => fn() }, getFilePath: () => file }, journal, () => undefined, assert.fail);
  await edits.ready(book);
  assert.deepEqual(discarded, [entry]);
  assert.equal(String(await readFile(file)), 'original');
});
