import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { PDFDocument } from 'pdf-lib';
import pg from 'pg';
import { createPostgresMetadataStore } from '../dist/server/postgres/index.js';
import { createChunkService } from '../dist/server/pdf-chunks/service.js';
import { createPageEditCoordinator } from '../dist/server/pdf-page-edit/coordinator.js';
import { openReaderPdf } from '../dist/server/pdf-page-edit/source.js';
import { localPdfRevision } from '../dist/server/pdf-page-edit/localFile.js';
import { createFilesystemService } from '../dist/server/services/filesystem.js';
import { TaskScheduler } from '../dist/server/tasks/taskScheduler.js';

const connectionString = process.env.PDFIT_TEST_DATABASE_URL;
test('one logical revision survives chunk retry and host changes but rejects different bytes at the same stamp',
  { skip: !connectionString, timeout: 60_000 }, async t => {
    const before = process.env.PDFIT_BACKGROUND_TASKS;
    process.env.PDFIT_BACKGROUND_TASKS = 'on';
    const schema = 'retry_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Pool({ connectionString });
    await admin.query('CREATE SCHEMA ' + schema);
    const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
    const root = await mkdtemp(path.join(tmpdir(), 'pdfit-retry-'));
    const scheduler = new TaskScheduler({ intervalMs: 90_000, periodic: false, concurrency: 1 });
    let chunks;
    t.after(async () => {
      chunks?.close();
      await scheduler.stop();
      await pool.end();
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
      await admin.end();
      await rm(root, { recursive: true, force: true });
      if (before === undefined) delete process.env.PDFIT_BACKGROUND_TASKS;
      else process.env.PDFIT_BACKGROUND_TASKS = before;
    });
    const store = await createPostgresMetadataStore(pool, path.join(root, 'assets'));
    const catalog = store.readerCatalog;
    const book = { folder: 'Library', filename: 'retry.pdf' };
    const filesystem = createFilesystemService(root, book.folder, undefined, true);
    const source = path.join(root, book.filename);
    const doc = await PDFDocument.create();
    for (let i = 0; i < 21; i++) doc.addPage();
    const bytes = Buffer.from(await doc.save());
    await writeFile(source, bytes);
    const modified = new Date(1700000000000);
    await utimes(source, modified, modified);
    const initial = await stat(source, { bigint: true });
    const physical = localPdfRevision(initial);
    const previous = 'a'.repeat(64);
    await store.syncBooks([{ ...book, size: bytes.length,
      modified_at: new Date(Math.round(Number(initial.mtimeNs) / 1e6)).toISOString() }]);
    await pool.query('INSERT INTO pdf_page_edit_versions VALUES($1,$2,$3)', [book.folder, book.filename, previous]);
    const { stamp } = await catalog.book(book);
    await catalog.saveCount(book, stamp, 22);
    chunks = createChunkService({ catalog, filesystem, scheduler, cacheRoot: path.join(root, '__chunk') });
    const run = async state => {
      const opening = chunks.open(book, previous, () => {}, new AbortController().signal);
      if (state === 'failed') await assert.rejects(opening);
      else await opening;
      await scheduler.whenIdle();
      assert.deepEqual(await catalog.chunkStates([book]), [state]);
    };
    async function original() {
      const opened = await openReaderPdf(filesystem, source, await catalog.book(book), previous);
      try { return await opened.handle.readFile(); } finally { await opened.handle.close(); }
    }
    assert.deepEqual(await original(), bytes);
    await run('failed');
    assert.equal((await catalog.book(book)).revision, previous);
    assert.equal(await catalog.chunkPlan(book, stamp, physical), undefined);
    assert.equal(await catalog.pageCount({ ...book, stamp }), 22);
    await catalog.saveCount(book, stamp, 21);
    const stale = { revision: previous, jobId: randomUUID(), digest: 'b'.repeat(64), identity: 'old' };
    await assert.rejects(catalog.ensureChunkPlan(book, stamp, physical, 21, stale), { code: 'conflict' });
    await run('ready');
    const current = await catalog.book(book);
    assert.equal(current.revision, previous);
    assert.equal(current.digest, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(current.alias, undefined);
    assert.equal((await chunks.open(book, previous, assert.fail, new AbortController().signal)).pageCount, 21);
    await assert.rejects(chunks.open(book, physical, assert.fail, new AbortController().signal), { code: 'conflict' });
    // An existing range map alone must not bypass the first content inspection.
    await pool.query('DELETE FROM reader_pdf_sources');
    assert.equal((await chunks.open(book, previous, () => {}, new AbortController().signal)).pageCount, 21);
    for (let i = 0; i < 250 && !(await catalog.book(book)).digest; i++) await delay(10);
    await scheduler.whenIdle();
    assert.equal((await catalog.book(book)).digest, current.digest);
    assert.equal((await chunks.open(book, previous, assert.fail, new AbortController().signal)).pageCount, 21);
    const move = async data => {
      await writeFile(source + '.copy', data);
      await utimes(source + '.copy', modified, modified);
      await rename(source + '.copy', source);
    };
    await move(bytes);
    assert.notEqual(localPdfRevision(await stat(source, { bigint: true })), physical);
    assert.deepEqual(await original(), bytes);
    assert.equal((await chunks.open(book, previous, () => {}, new AbortController().signal)).pageCount, 21);
    for (let i = 0; i < 250 && (await catalog.book(book)).verifiedIdentity === current.verifiedIdentity; i++) await delay(10);
    await scheduler.whenIdle();
    assert.equal((await chunks.open(book, previous, assert.fail, new AbortController().signal)).chunks.length, 2);
    assert.equal((await catalog.book(book)).revision, previous);
    const changed = Buffer.from(bytes);
    changed[7] = changed[7] === 55 ? 54 : 55;
    assert.equal((await PDFDocument.load(changed)).getPageCount(), 21);
    await move(changed);
    await assert.rejects(original(), { code: 'conflict' });
    await assert.rejects(chunks.open(book, previous, assert.fail, new AbortController().signal), { code: 'conflict' });
    assert.equal((await catalog.book(book)).digest, current.digest);

    await move(bytes);
    const restored = await chunks.open(book, previous, () => {}, new AbortController().signal);
    assert.equal(restored.pageCount, 21);
    assert.deepEqual(await original(), bytes);
  });

test('chunk editing moves the PG map before publication and preserves the reader revision after write-back',
  { skip: !connectionString, timeout: 60_000 }, async t => {
    const before = process.env.PDFIT_BACKGROUND_TASKS;
    process.env.PDFIT_BACKGROUND_TASKS = 'on';
    const schema = 'lifecycle_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Pool({ connectionString });
    await admin.query('CREATE SCHEMA ' + schema);
    const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
    const root = await mkdtemp(path.join(tmpdir(), 'pdfit-lifecycle-'));
    const scheduler = new TaskScheduler({ intervalMs: 90_000, periodic: false, concurrency: 2 });
    let release;
    let chunks;
    t.after(async () => {
      release?.();
      chunks?.close();
      await scheduler.stop();
      await pool.end();
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
      await admin.end();
      await rm(root, { recursive: true, force: true });
      if (before === undefined) delete process.env.PDFIT_BACKGROUND_TASKS;
      else process.env.PDFIT_BACKGROUND_TASKS = before;
    });
    const store = await createPostgresMetadataStore(pool, path.join(root, 'assets'));
    const catalog = store.readerCatalog;
    const book = { folder: 'Library', filename: 'lifecycle.pdf' };
    const filesystem = createFilesystemService(root, book.folder, undefined, true);
    const source = path.join(root, book.filename);
    const doc = await PDFDocument.create();
    for (let i = 1; i <= 41; i++) doc.addPage([100 + i, 300]);
    doc.getForm(); // An empty AcroForm must survive extraction and write-back.
    await writeFile(source, await doc.save());
    const initial = await stat(source);
    await store.syncBooks([{ ...book, size: initial.size, modified_at: initial.mtime.toISOString() }]);
    chunks = createChunkService({ catalog, filesystem, scheduler, cacheRoot: path.join(root, '__chunk') });
    const events = [];
    const coordinator = createPageEditCoordinator(filesystem, store.pageEditJournal, () => undefined,
      event => events.push(event), undefined, catalog);
    // Hold only the publication guard. The real workers and scheduler still execute.
    let publication;
    coordinator.bindWriteback(scheduler, async (_, action) => { await publication; return action(); });
    const save = (revision, operation, page) => coordinator.saveChunk(chunks, book, revision, { page, operation });
    const failures = () => scheduler.status().types.flatMap(type => type.recentFailures);
    const start = (await catalog.book(book)).revision;
    assert.deepEqual(await catalog.chunkStates([book]), ['missing']);
    const rejection = await catalog.requestChunk(book, false);
    await pool.query("UPDATE reader_pdf_chunk_status SET state='unsupported' WHERE job_id=$1", [rejection.ticket.id]);
    assert.deepEqual(await catalog.chunkStates([book]), ['missing']);
    const retry = await catalog.requestChunk(book, false);
    assert.equal(await catalog.settleChunk(retry.ticket, 'unsupported'), true);
    assert.deepEqual(await catalog.chunkStates([book]), ['unsupported']);
    assert.deepEqual(await catalog.requestChunk(book, false), { state: 'unsupported' });
    await pool.query("DELETE FROM reader_pdf_chunk_status WHERE job_id=$1", [retry.ticket.id]);
    await assert.rejects(save(start, 'insert-before', 20), { code: 'conflict' });
    assert.deepEqual(events, []);
    assert.deepEqual(await catalog.chunkStates([book]), ['missing']);
    const first = await chunks.open(book, start, () => {}, new AbortController().signal);
    await scheduler.whenIdle();
    assert.deepEqual(failures(), []);
    assert.equal(first.pageCount, 41);
    assert.deepEqual(await catalog.chunkStates([book, { ...book, filename: 'absent.pdf' }, book]),
      ['ready', 'missing', 'ready']);
    assert.equal((await chunks.open(book, start, assert.fail, new AbortController().signal)).pageCount, 41);
    // A pre-upgrade mapping is an inventory, never evidence of a complete set.
    await pool.query('DELETE FROM reader_pdf_chunk_status');
    assert.deepEqual(await catalog.chunkStates([book]), ['missing']);
    const [legacy] = await catalog.pendingChunks(true);
    assert.deepEqual(legacy.book, book);
    const stamp = (await catalog.book(book)).stamp;
    assert.equal(await catalog.currentChunkTicket(legacy, stamp), true);
    await pool.query("UPDATE books SET registered_at=now()+interval '1 hour' WHERE filename='lifecycle.pdf'");
    assert.equal(await catalog.currentChunkTicket(legacy, stamp), false);
    const replacementJob = await catalog.requestChunk(book, false);
    assert.equal(await catalog.currentChunkTicket(legacy, stamp), false);
    assert.equal(await catalog.settleChunk(legacy, 'failed'), false);
    assert.equal(await catalog.currentChunkTicket(replacementJob.ticket, stamp), true);
    assert.deepEqual(await catalog.chunkStates([book]), ['pending']);
    assert.equal(await catalog.settleChunk(replacementJob.ticket, 'failed'), true);
    assert.deepEqual(await catalog.chunkStates([book]), ['failed']);
    await chunks.open(book, start, () => {}, new AbortController().signal);
    await scheduler.whenIdle();
    assert.deepEqual(await catalog.chunkStates([book]), ['ready']);
    assert.equal(await catalog.settleChunk(legacy, 'failed'), false);
    // An FK cascade alone cannot move a cache directory.
    await pool.query("UPDATE books SET filename='moved.pdf' WHERE filename='lifecycle.pdf'");
    assert.deepEqual(await catalog.chunkStates([{ ...book, filename: 'moved.pdf' }]), ['missing']);
    await pool.query("UPDATE books SET filename='lifecycle.pdf' WHERE filename='moved.pdf'");
    await pool.query("UPDATE books SET size=size+1 WHERE filename='lifecycle.pdf'");
    assert.deepEqual(await catalog.chunkStates([book]), ['missing']);
    await pool.query("UPDATE books SET size=size-1 WHERE filename='lifecycle.pdf'");
    await pool.query(`INSERT INTO book_page_ocr_search(folder,filename,page_index,source_size,source_modified_at,body)
      SELECT folder,filename,3,size,modified_at,'stay searchable' FROM books WHERE folder=$1 AND filename=$2`,
      [book.folder, book.filename]);
    const complete = catalog.finishWriteback.bind(catalog);
    const duringRename = [];
    catalog.finishWriteback = async (job, physical) => {
      // The file now has a new inode but the transaction still points at the old base.
      const snapshot = await chunks.open(book, job.revision, assert.fail, new AbortController().signal);
      const live = await chunks.chunk(book, job.revision, snapshot.generation, 1);
      await live.handle.close();
      duringRename.push(snapshot.pageCount);
      return complete(job, physical);
    };
    const secondFile = (await chunks.editTarget(book, start, 21)).path;
    const baseline = await stat(secondFile, { bigint: true });
    const ranges = manifest => manifest.chunks.map(({ start, end }) => [start, end]);

    async function edit(previous, operation, page, expected) {
      publication = new Promise(resolve => { release = resolve; });
      const oldBytes = await readFile(source);
      const revision = await save(previous, operation, page);
      const count = expected.at(-1)[1];
      try {
        await setImmediate();
        const current = await catalog.book(book);
        assert.equal(current.revision, revision);
        assert.equal(current.physicalRevision, localPdfRevision(await stat(source, { bigint: true })));
        assert.equal(await catalog.pageCount({ ...book, stamp: current.stamp }), count);
        assert.equal(await catalog.hasWriteback(book), true);
        assert.deepEqual(await catalog.chunkStates([book]), ['ready']);
        const live = await chunks.open(book, revision, assert.fail, new AbortController().signal);
        assert.deepEqual(ranges(live), expected);
        assert.equal(live.pages.length, count);
        assert.deepEqual(await readFile(source), oldBytes);
        await assert.rejects(coordinator.originalReady(book), { code: 'busy' });
      } finally { release(); }
      await scheduler.whenIdle();
      assert.deepEqual(failures(), []);
      assert.equal(await catalog.hasWriteback(book), false);
      assert.deepEqual(await catalog.chunkStates([book]), ['ready']);
      const published = await catalog.book(book);
      assert.equal(published.alias, undefined);
      assert.equal(published.revision, revision);
      assert.equal(published.digest, createHash('sha256').update(await readFile(source)).digest('hex'));
      assert.equal(await catalog.pageCount({ ...book, stamp: published.stamp }), count);
      const alias = await chunks.open(book, revision, assert.fail, new AbortController().signal);
      const fresh = await chunks.open(book, published.revision, assert.fail, new AbortController().signal);
      assert.equal(alias.generation, fresh.generation);
      assert.deepEqual(ranges(alias), expected);
      const pdf = await PDFDocument.load(await readFile(source));
      assert.equal(pdf.getPageCount(), count);
      const second = await chunks.chunk(book, revision, alias.generation, 2);
      const bytes = await second.handle.readFile().finally(() => second.handle.close());
      const chunk = await PDFDocument.load(bytes);
      const dimensions = page => [page.getWidth(), page.getHeight(), page.getRotation().angle];
      assert.deepEqual(chunk.getPages().map(dimensions), pdf.getPages().slice(expected[1][0] - 1, expected[1][1]).map(dimensions));
      return { revision, pdf };
    }

    const enlarged = [[1, 21], [22, 41], [42, 42]];
    const inserted = await edit(start, 'insert-before', 20, enlarged);
    assert.equal(inserted.pdf.getPage(19).getWidth(), 120);
    assert.equal(inserted.pdf.getPage(20).getWidth(), 120);
    assert.equal((await chunks.editTarget(book, inserted.revision, 22)).path, secondFile);
    assert.equal((await stat(secondFile, { bigint: true })).mtimeNs, baseline.mtimeNs);
    const rotated = await edit(inserted.revision, 'right', 22, enlarged);
    assert.equal(rotated.pdf.getPage(21).getRotation().angle, 90);
    const last = await edit(rotated.revision, 'delete', 42, [[1, 21], [22, 41]]);
    assert.equal(last.pdf.getPage(40).getWidth(), 140);
    const shrunk = await edit(last.revision, 'delete', 20, [[1, 20], [21, 40]]);
    assert.equal(shrunk.pdf.getPage(20).getRotation().angle, 90);
    assert.deepEqual(events.map(event => event.change.pageCount), [42, 42, 41, 40]);
    assert.deepEqual(duringRename, [42, 42, 41, 40]);
    assert.equal((await pool.query(`SELECT body FROM book_page_ocr_search s JOIN books b USING(folder,filename)
      WHERE s.page_index=3 AND s.source_size=b.size AND s.source_modified_at=b.modified_at`)).rows[0]?.body, 'stay searchable');

    // New edits accepted while a write-back is already running must be replayed
    // together. The first output cannot overwrite the second edit.
    publication = new Promise(resolve => { release = resolve; });
    const queued = await save(shrunk.revision, 'insert-after', 2);
    await setImmediate();
    const latest = await save(queued, 'right', 3);
    assert.equal((await catalog.queuedEdit(book)).operations.length, 2);
    release();
    for (let i = 0; i < 500 && await catalog.hasWriteback(book); i++) await delay(10);
    await scheduler.whenIdle();
    assert.equal(await catalog.hasWriteback(book), false);
    const replayed = await PDFDocument.load(await readFile(source));
    assert.equal(replayed.getPageCount(), 41);
    assert.equal(replayed.getPage(2).getRotation().angle, 90);
    assert.equal((await chunks.open(book, latest, assert.fail, new AbortController().signal)).pageCount, 41);

    // Hold the publisher and substitute an unrelated external file.
    // The edited chunks must remain available, the replacement must survive.
    publication = new Promise(resolve => { release = resolve; });
    const held = await save(latest, 'right', 6);
    const replacement = await PDFDocument.create();
    replacement.addPage([300, 300]);
    const other = Buffer.from(await replacement.save());
    await writeFile(source, other);
    release();
    await setImmediate();
    await scheduler.whenIdle();
    assert.deepEqual(await readFile(source), other);
    assert.equal((await chunks.open(book, held, assert.fail, new AbortController().signal)).pageCount, 41);
    assert.equal((await catalog.queuedEdit(book)).revision, held);
    await assert.rejects(save(held, 'delete', 7), {code: 'conflict'});
  });
