import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { editChunk } from '../dist/server/pdf-chunks/edit.js';
import { checkDirectory, chunkMeta, chunkPath, directory, publishChunk } from '../dist/server/pdf-chunks/storage.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t, count, start = 17, pageCount = 96) {
  const cacheRoot = await mkdtemp(path.join(os.tmpdir(), 'pdfit-edit-chunk-'));
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));
  const source = { cacheRoot, sourcePath: path.join(cacheRoot, 'original.pdf'), rootFolderName: 'books',
    folder: 'tech/pdf', filename: 'sample.pdf', physicalRevision: 'A', identity: 'A:1' };
  await writeFile(source.sourcePath, 'untouched');
  await checkDirectory(cacheRoot, directory(source), true);
  const chunk = { start, end: start + count - 1, id: 2, fileKey: 'a'.repeat(32) };
  const file = chunkPath(source, chunk.fileKey);
  const pdf = await PDFDocument.create();
  const pages = [];
  for (let index = 0; index < count; index++) {
    pdf.addPage([500 + index, 800]);
    pages.push({ index, widthPts: 500 + index, heightPts: 800, rotation: 0 });
  }
  const bytes = await pdf.save();
  await writeFile(file + '.part', bytes);
  await publishChunk(source, chunk.fileKey, file + '.part', pages, hash(bytes));
  return { source, chunk, path: file, pages, pageCount, original: hash(bytes) };
}

async function published(target, files) {
  const pages = [];
  for (const { fileKey, length } of files) {
    assert.notEqual(fileKey, target.chunk.fileKey);
    const meta = await chunkMeta(target.source, { fileKey, start:1, end:length });
    const bytes = await readFile(chunkPath(target.source, fileKey));
    assert.equal(hash(bytes), meta.hash);
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), length);
    assert.deepEqual(meta.pages.map(page => page.index), Array.from({length}, (_, i) => i));
    pages.push(...meta.pages);
  }
  assert.equal(hash(await readFile(target.path)), target.original);
  assert.equal(await readFile(target.source.sourcePath, 'utf8'), 'untouched');
  assert.equal((await readdir(directory(target.source))).some(name => name.endsWith('.part')), false);
  return pages;
}

test('chunk rotation uses local page positions and returns the global change with PDFium geometry', async t => {
  const target = await fixture(t, 5);
  const stages = [];
  const { change, files } = await editChunk(target, { page:19, operation:'right' }, step => stages.push(step));
  assert.deepEqual(stages, ['reading','editing','writing']);
  assert.deepEqual(change, {page:19, operation:'right', pageCount:96, rotationBasis:{width:502,height:800}});
  assert.deepEqual(files.map(f => f.length), [5]);
  const pages = await published(target, files);
  assert.deepEqual(pages.map(p => p.widthPts), [500,501,800,503,504]);
  assert.equal(pages[2].heightPts, 502);
});

test('insertion splits only the oversized chunk, retains the image for writeback and preserves page order', async t => {
  const target = await fixture(t, 40);
  const image = await sharp({create:{width:2,height:2,channels:3,background:'green'}}).png().toBuffer();
  const before = hash(image);
  const input = { page:36, operation:'insert-after', image };
  const { change, files } = await editChunk(target, input);
  assert.equal(hash(input.image), before);
  assert.equal(input.page, 36);
  assert.equal(change.page, 36);
  assert.equal(change.pageCount, 97);
  assert.deepEqual(files.map(f => f.length), [20,21]);
  const pages = await published(target, files);
  const widths = target.pages.map(p => p.widthPts);
  widths.splice(20, 0, 519);
  assert.deepEqual(pages.map(p => p.widthPts), widths);
});

test('inserting at 39 pages stays in one range and deleting its first page shifts local indexes', async t => {
  const target = await fixture(t, 39);
  const inserted = await editChunk(target, {page:17, operation:'insert-before'});
  assert.deepEqual(inserted.files.map(f => f.length), [40]);
  assert.equal(inserted.change.pageCount, 97);
  assert.deepEqual((await published(target, inserted.files)).slice(0, 3).map(p => p.widthPts), [500,500,501]);
  const removed = await editChunk(target, {page:17, operation:'delete'});
  assert.deepEqual(removed.files.map(f => f.length), [38]);
  assert.equal(removed.change.pageCount, 95);
  assert.equal((await published(target, removed.files))[0].widthPts, 501);
});

test('deleting a one-page chunk removes the range, but the last page of a book is protected', async t => {
  const target = await fixture(t, 1, 1, 2);
  const input = {page:1, operation:'delete'};
  assert.deepEqual(await editChunk(target, input), { change:{...input,pageCount:1}, files:[] });
  await published(target, []);
  await assert.rejects(editChunk({...target,pageCount:1}, input), {code:'last-page'});
});

test('stale, out-of-range and mismatched paths cannot publish a replacement', async t => {
  const target = await fixture(t, 3);
  const input = {page:17, operation:'left'};
  await assert.rejects(editChunk(target, {...input, page:20}), {code:'invalid'});
  await assert.rejects(editChunk({...target,path:target.source.sourcePath}, input), {code:'conflict'});
  await writeFile(target.path, 'damaged');
  await assert.rejects(editChunk(target, input), {code:'conflict'});
  assert.equal((await readdir(directory(target.source))).length, 2);
});
