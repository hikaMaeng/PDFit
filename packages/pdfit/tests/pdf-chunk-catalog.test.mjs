import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { findPdfChunk } from '../dist/common/protocol/pdfChunks.js';
import { createPostgresMetadataStore } from '../dist/server/postgres/index.js';
import { DocumentLoadSource } from '../dist/front/viewer/documentLoadSource.js';
import { pdfitMessage } from '../dist/front/i18n/messages.js';

test('only the active book owns the chunk indicator and its localized count', () => {
  const source = new DocumentLoadSource();
  let changes = 0;
  const unsubscribe = source.subscribe(() => changes++);
  const ranges = Array.from({length: 20}, (_, i) => ({id:i+1, start:i*20+1, end:i*20+20}));
  const update = source.beginChunks(ranges);
  update(5, 'loading');
  update(5, 'received');
  const snapshot = source.getChunkProgress();
  update(5, 'received');
  assert.equal(source.getChunkProgress(), snapshot);
  assert.equal(changes, 3);
  assert.deepEqual(source.chunkBlocks[4], {id:5, start:81, end:100, state:'received'});
  assert.equal(source.chunkBlocks[0].state, 'pending');
  for (const language of ['en','ko','zh','es','hi','ar','fr','pt','ru','ms','bn','ja']) {
    const label = pdfitMessage(language, 'viewer.pdf.chunks.status', snapshot);
    assert.match(label, /1/);
    assert.match(label, /20/);
    assert.doesNotMatch(label, /[{}]/);
  }
  const next = source.beginChunks(ranges.slice(0, 3));
  update(2, 'received');
  assert.equal(source.getChunkProgress().loaded, 0);
  source.clear();
  next(1, 'received');
  assert.equal(changes, 5);
  assert.equal(source.chunkBlocks.length, 0);
  assert.equal(source.getChunkProgress(), undefined);
  assert.equal(source.getSource(), null);
  unsubscribe();
  source.beginChunks(ranges);
  assert.equal(changes, 5);
});

const connectionString = process.env.PDFIT_TEST_DATABASE_URL;
test('page edit journal moves the resume page and the last chunk in the same commit', { skip: !connectionString }, async t => {
  const schema = 'chunks_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  const root = await mkdtemp(path.join(tmpdir(), 'pdfit-chunk-catalog-'));
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    await rm(root, { recursive: true, force: true });
  });
  const store = await createPostgresMetadataStore(pool, path.join(root, 'assets'));
  const catalog = store.readerCatalog;
  const book = { folder: 'books', filename: 'boundaries.pdf' };
  const source = n => ({
    size: 4000 + n, modifiedAt: new Date(1700000000000 + 1000 * n).toISOString(),
    revision: randomUUID(), cacheStamp: (1700000000000 + 1000 * n) + '-' + (4000 + n),
  });
  let previous = source(0);
  await store.syncBooks([{ ...book, size: previous.size, modified_at: previous.modifiedAt }]);
  const { ticket } = await catalog.requestChunk(book, false);
  const initial = await catalog.ensureChunkPlan(book, previous.cacheStamp, previous.revision, 400, {
    revision: (await catalog.book(book)).revision, jobId: ticket.id, identity: 'first', digest: 'b'.repeat(64),
  });
  assert.equal(await catalog.settleChunk(ticket, 'ready', previous.revision, 400), true);
  assert.equal(initial.length, 20);
  const cancelled = { book, previous, change: {page: 20, operation: 'delete', pageCount: 399},
    staged: randomUUID(), digest: 'unused' };
  await store.pageEditJournal.begin(cancelled);
  await store.pageEditJournal.discard(cancelled);
  assert.deepEqual(await catalog.chunkPlan(book, previous.cacheStamp, previous.revision), initial);
  await pool.query('INSERT INTO viewer_state(folder,filename,page,scroll_top) VALUES ($1,$2,20,350)',
    [book.folder, book.filename]);
  for (const [n, operation, pageCount, resume] of [[1, 'insert-before', 401, 21], [2, 'delete', 400, 20]]) {
    const entry = { book, previous, change: { page: 20, operation, pageCount }, staged: randomUUID(), digest: 'a'.repeat(64) };
    const published = source(n);
    await store.pageEditJournal.begin(entry);
    await assert.rejects(catalog.book(book), { code: 'conflict' });
    await store.pageEditJournal.complete(entry, published);
    // A late thumbnail or manifest worker must not put the old count back.
    await catalog.saveCount(book, previous.cacheStamp, 999);
    const latest = await catalog.book(book);
    assert.equal(latest.stamp, published.cacheStamp);
    assert.equal(await catalog.pageCount({ ...book, stamp: previous.cacheStamp }), undefined);
    const count = await catalog.pageCount({ ...book, stamp: latest.stamp });
    assert.equal(count, pageCount);
    const plan = await catalog.chunkPlan(book, latest.stamp, published.revision);
    assert.equal(plan.length, 20);
    assert.equal(plan.at(-1).end, pageCount);
    assert.notEqual(plan[0].fileKey, initial[0].fileKey);
    assert.deepEqual(plan.slice(1).map(c => c.fileKey), initial.slice(1).map(c => c.fileKey));
    assert.equal(findPdfChunk(plan, 21).id, n === 1 ? 1 : 2);
    assert.equal(findPdfChunk(plan, 22).id, 2);
    const position = await store.getViewerState(book.folder, book.filename);
    assert.equal(position.page, resume);
    assert.equal(position.scrollTop, 0);
    previous = published;
  }

  const before = await catalog.chunkPlan(book, previous.cacheStamp, previous.revision);
  const nextOp = { operation: 'insert-before', page: 21 };
  const commit = fileKey => catalog.commitChunkEdit(book, previous, previous.revision, before[1].fileKey,
    {...nextOp, pageCount: 401}, [{fileKey, length: 21}], nextOp);
  // A database error cannot move a bookmark without publishing its matching range.
  await pool.query('ALTER TABLE pdf_chunk_writeback ADD CONSTRAINT test_failure CHECK(false)');
  await assert.rejects(commit('f'.repeat(32)), {code:'23514'});
  assert.deepEqual(await catalog.chunkPlan(book, previous.cacheStamp, previous.revision), before);
  assert.equal(await catalog.pageCount({...book,stamp: previous.cacheStamp}), 400);
  await pool.query('ALTER TABLE pdf_chunk_writeback DROP CONSTRAINT test_failure');
  const logical = await commit('e'.repeat(32));
  await assert.rejects(commit('d'.repeat(32)), {code:'conflict'});
  await catalog.saveCount(book, previous.cacheStamp, 400);
  const job = await catalog.queuedEdit(book);
  assert.equal(job.revision, logical);
  assert.equal(job.pageCount, 401);
  assert.deepEqual(job.operations, [nextOp]);
  assert.equal((await catalog.book(book)).physicalRevision, previous.revision);
  await assert.rejects(catalog.finishWriteback(job, source(3)), {code:'conflict'});
  assert.equal(await catalog.hasWriteback(book), true);
  await catalog.publishing(job, 'a'.repeat(64));
  const final = source(3);
  await catalog.finishWriteback(job, final);
  assert.equal(await catalog.hasWriteback(book), false);
  assert.equal((await catalog.book(book)).revision, logical);
  const updated = await catalog.chunkPlan(book, final.cacheStamp, final.revision);
  assert.equal(updated[1].end, 41);
  assert.equal(updated[2].fileKey, initial[2].fileKey);
});
