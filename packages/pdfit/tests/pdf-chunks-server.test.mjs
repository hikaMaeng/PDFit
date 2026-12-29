import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { degrees, PDFDocument, PDFName, rgb } from 'pdf-lib';
import { isLibraryFolderPath, normalizeNewFolderName } from '../dist/common/protocol/library-folder/index.js';
import { createChunkService } from '../dist/server/pdf-chunks/service.js';
import { editChunk } from '../dist/server/pdf-chunks/edit.js';
import { mountChunkRoutes } from '../dist/server/pdf-chunks/router.js';
import { ChunkCatalog } from '../dist/server/postgres/pdfChunks.js';
import { describe, pdfium } from '../dist/server/pdf-chunks/pdfium.js';
import { chunkPath, directory, publishChunk } from '../dist/server/pdf-chunks/storage.js';
import { localPdfRevision } from '../dist/server/pdf-page-edit/localFile.js';
import { createFilesystemService } from '../dist/server/services/filesystem.js';
import { TaskScheduler } from '../dist/server/tasks/taskScheduler.js';
import { TaskWorkerPool } from '../dist/server/tasks/taskWorkerPool.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const key = () => randomBytes(16).toString('hex');

test('library status uses one ordered PG read, with zero file, queue or write operations', async () => {
  const queries = [];
  const catalog = new ChunkCatalog({
    async query(sql, values) {
      queries.push([sql, values]);
      return { rows: values[1].map(name => ({ state: name === 'a.pdf' ? 'ready' : 'missing' })) };
    },
  });
  // Account startup is independent of the status handler.
  catalog.pendingChunks = async () => [];
  const forbidden = new Proxy({}, { get() { assert.fail('library status touched the filesystem'); } });
  const scheduler = { register() {}, submit() { assert.fail('library status enqueued a task'); } };
  const service = createChunkService({ catalog, scheduler, cacheRoot: '', filesystem: forbidden, fileOperations: forbidden });
  const posts = new Map();
  mountChunkRoutes({ get() {}, post(name, handle) { posts.set(name, handle); } }, service);
  let status = 200;
  let body;
  const response = {
    status(code) { status = code; return this; }, set() { return this; }, json(value) { body = value; },
  };
  const read = books => posts.get('/chunk-status')({ body: { books } }, response);
  const books = ['a.pdf', 'b.pdf', 'a.pdf'].map(filename => ({ folder: 'Books', filename }));
  await read(books);
  assert.equal(status, 200);
  assert.deepEqual(body, { states: ['ready', 'missing', 'ready'] });
  assert.equal(queries.length, 1);
  assert.match(queries[0][0], /^\s*SELECT/);
  assert.match(queries[0][0], /WITH ORDINALITY/);
  assert.deepEqual(queries[0][1][1], ['a.pdf', 'b.pdf', 'a.pdf']);
  await read(Array(200).fill(books[0]));
  assert.equal(body.states.length, 200);
  for (const invalid of [null, [null], [{ folder: '__chunk', filename: 'a.pdf' }], Array(201).fill(books[0])]) {
    status = 200;
    await read(invalid);
    assert.equal(status, 400);
  }
  assert.equal(queries.length, 2);
  service.close();
});

test('manual registration, retry and startup replay only access source data once a worker slot is available', async () => {
  const book = { folder: 'books', filename: 'manual.pdf' };
  const ticket = { book, id: key() };
  const tasks = [];
  let definition;
  let state = 'pending';
  const events = [];
  const catalog = {
    pendingChunks: async () => [ticket],
    requestChunk: async () => ({ state, ticket }),
    settleChunk: async (_, next) => { state = next; return true; },
    book() { assert.fail('source lookup during queue admission'); },
  };
  const scheduler = {
    register(value) { definition = value; },
    submit(_, task) { tasks.push(task); return 'queued'; },
  };
  const service = createChunkService({ catalog, scheduler, cacheRoot: '', changed: () => events.push(state) });
  await delay(0);
  assert.equal(tasks.length, 1);
  const posts = new Map();
  mountChunkRoutes({ get() {}, post(name, handle) { posts.set(name, handle); } }, service);
  let result;
  const res = { set() { return this; }, json(body) { result = body; } };
  const register = () => posts.get('/:name/files/:filename/chunks')({
    body: {}, params: { name: book.folder, filename: book.filename },
  }, res);
  await Promise.all([register(), register(), register()]);
  assert.deepEqual(result, { state: 'pending' });
  assert.equal(tasks.length, 1);
  await definition.onSettled(tasks[0], { ok: false });
  assert.deepEqual(events, ['failed']);
  state = 'pending';
  ticket.id = key();
  await register();
  assert.equal(tasks.length, 2);
  service.close();
});

async function input(count = 42) {
  const document = await PDFDocument.create();
  for (let index = 0; index < count; index++) {
    const page = document.addPage([250 + index, 450 - index]);
    page.setRotation(degrees(90 * (index % 4)));
    page.drawRectangle({ x: 40 + index, y: 50, width: 100, height: 125, color: rgb(index / count, .7, .2) });
    page.drawText('Unique page ' + (index + 1), { x: 20, y: 200, size: 12 });
  }
  return document.save();
}

async function rendered(data) {
  const pdf = await pdfium();
  const wasm = pdf.pdfium;
  const address = wasm.wasmExports.malloc(data.length);
  wasm.HEAPU8.set(data, address);
  const doc = pdf.FPDF_LoadMemDocument(address, data.length, '');
  assert.ok(doc);
  try {
    return describe(pdf, doc, pdf.FPDF_GetPageCount(doc)).map(geometry => {
      const page = pdf.FPDF_LoadPage(doc, geometry.index);
      const bmp = pdf.FPDFBitmap_Create(128, 128, 1);
      try {
        pdf.FPDFBitmap_FillRect(bmp, 0, 0, 128, 128, 0xffffffff);
        pdf.FPDF_RenderPageBitmap(bmp, page, 0, 0, 128, 128, 0, 0x10);
        const start = pdf.FPDFBitmap_GetBuffer(bmp);
        const end = start + pdf.FPDFBitmap_GetStride(bmp) * 128;
        return { geometry, rotation: pdf.FPDFPage_GetRotation(page), hash: hash(wasm.HEAPU8.subarray(start, end)) };
      } finally {
        pdf.FPDFBitmap_Destroy(bmp);
        pdf.FPDF_ClosePage(page);
      }
    });
  } finally {
    pdf.FPDF_CloseDocument(doc);
    wasm.wasmExports.free(address);
  }
}

async function fixture(t, folder = '문서/강의', data) {
  const root = await mkdtemp(path.join(tmpdir(), 'pdfit-chunk-test-'));
  const filesystem = createFilesystemService(root, 'Library', undefined, true);
  const book = { folder, filename: '테스트.pdf' };
  const source = filesystem.getFilePath(book.folder, book.filename);
  await mkdir(path.dirname(source), { recursive: true });
  const original = data ?? await input();
  await writeFile(source, original);
  const revision = localPdfRevision(await stat(source, { bigint: true }));
  const state = { current: { revision, stamp: 's' }, physical: revision, count: undefined, plan: undefined, jobs: [] };
  state.status = 'missing';
  state.events = [];
  const catalog = {
    async pendingChunks() { return []; },
    async requestChunk(book, repair) {
      if (!repair && ['ready', 'unsupported'].includes(state.status)) return { state: state.status };
      if (state.status === 'pending') return { state: state.status, ticket: state.ticket };
      state.status = 'pending';
      state.ticket = { book, id: key() };
      return { state: state.status, ticket: state.ticket, changed: true };
    },
    async chunkStates(books) { return books.map(() => state.status); },
    async currentChunkTicket(ticket, stamp) {
      return !state.obsolete && state.ticket.id === ticket.id && state.current.stamp === stamp;
    },
    async settleChunk(ticket, next) {
      if (ticket.id !== state.ticket.id) return false;
      state.status = next;
      return true;
    },
    async book() { return { fileRevision: state.physical, ...state.current }; },
    async pageCount() { return state.count; },
    async chunkPlan(_, stamp, physical) { if (physical === state.physical && stamp === state.current.stamp) return state.plan; },
    async ensureChunkPlan(_, stamp, physical, count, inspection) {
      state.current.digest = inspection.digest;
      assert.equal(stamp, state.current.stamp);
      if (physical !== state.physical) state.plan = undefined;
      state.physical = physical;
      state.count = count;
      state.plan ??= Array.from({ length: Math.ceil(count / 20) }, (_, i) =>
        ({ fileKey: key(), id: i + 1, start: 1 + 20 * i, end: Math.min(count, 20 * (i + 1)) }));
      return state.plan;
    },
  };
  const pool = new TaskWorkerPool({ size: 2 });
  const runner = {
    size: 2, get idleSlots() { return pool.idleSlots; },
    run(envelope) { state.jobs.push(envelope.payload.missing?.map(c => c.id) ?? 'inspect'); return pool.run(envelope); },
  };
  const scheduler = new TaskScheduler({ runner, periodic: false, intervalMs: 90000 });
  const cacheRoot = path.join(root, '__chunk');
  const service = createChunkService({ catalog, filesystem, scheduler, cacheRoot,
    changed: () => state.events.push(state.status) });
  async function finish(previous = 0) {
    for (let i = 0; i < 200 && state.jobs.length === previous; i++) await delay(10);
    await scheduler.whenIdle();
    assert.deepEqual(scheduler.status().types[0].recentFailures, []);
    assert.ok(state.jobs.length > previous, 'expected a queued worker');
  }
  t.after(async () => {
    service.close();
    await scheduler.stop();
    await pool.close();
    await rm(root, { recursive: true, force: true });
  });
  return { filesystem, cacheRoot, service, book, original, revision, source, state, finish, scheduler };
}

test('an obsolete queue ticket cannot start extraction or mark a replacement book failed', async t => {
  const { service, book, scheduler, state, cacheRoot } = await fixture(t);
  state.obsolete = true;
  assert.equal(await service.request(book), 'pending');
  await scheduler.whenIdle();
  assert.deepEqual(state.jobs, []);
  assert.deepEqual(state.events, ['pending']);
  await assert.rejects(stat(cacheRoot), { code: 'ENOENT' });
});

test('while PG reports pending, opening a book or preparing an edit never inspects the volume', async t => {
  const { service, book, revision, state, source } = await fixture(t);
  state.status = 'pending';
  await unlink(source);
  assert.equal(await service.open(book, revision, 1), undefined);
  assert.equal(await service.editTarget(book, revision, 1), undefined);
  assert.deepEqual(state.jobs, []);
  await assert.rejects(service.open(book, 'old', 1), { code: 'conflict' });
});

test('one miss returns immediately, coalesces concurrent uploads and renders identical 20+20+2 pages', async t => {
  const { filesystem, service, cacheRoot, book, original, revision, state, finish } = await fixture(t);
  const requests = Array.from({ length: 6 }, () => service.open(book, revision, 24));
  service.enqueue(book);
  assert.equal(await service.request(book), 'pending');
  assert.deepEqual(await service.states([book]), ['pending']);
  assert.deepEqual(await Promise.all(requests), Array(6).fill(undefined));
  await finish();
  assert.deepEqual(state.jobs, ['inspect', [1, 2, 3]]);
  assert.deepEqual(state.events, ['pending', 'ready']);
  assert.equal(await service.request(book), 'ready');
  const manifest = await service.open(book, revision, 24);
  const expected = await rendered(original);
  assert.equal(manifest.pageCount, 42);
  assert.deepEqual(manifest.pages, expected.map(p => p.geometry));
  assert.equal(state.count, 42);
  const actual = [];
  for (const { id } of manifest.chunks) {
    const { handle, size, hash: digest } = await service.chunk(book, revision, manifest.generation, id);
    const bytes = await handle.readFile().finally(() => handle.close());
    assert.equal(bytes.length, size);
    assert.equal(hash(bytes), digest);
    for (const page of await rendered(bytes)) {
      page.geometry.index = actual.length;
      actual.push(page);
    }
  }
  assert.deepEqual(actual, expected);
  const target = await service.editTarget(book, revision, 21);
  assert.equal(directory(target.source), path.join(cacheRoot, book.folder, book.filename));
  assert.equal(target.chunk.id, 2);
  assert.equal(target.pages[0].index, 0);
  assert.ok(!(await filesystem.listChildFolderNames()).includes('__chunk'));
  assert.equal(isLibraryFolderPath('__CHuNk./x'), false);
  assert.equal(normalizeNewFolderName('__chunk'), null);
  await assert.rejects(service.chunk(book, revision, 'c'.repeat(64), 1), { code: 'conflict' });
  await assert.rejects(service.open(book, 'old', 1), { code: 'conflict' });
});

test('a lost file, damaged metadata and PG count drift only repair affected pieces', async t => {
  const { service, cacheRoot, book, revision, state, finish } = await fixture(t, 'Library');
  assert.equal(await service.editTarget(book, revision, 3), undefined);
  await finish();
  const target = await service.editTarget(book, revision, 1);
  assert.equal(directory(target.source), path.join(cacheRoot, book.filename));
  const first = await stat(target.path, { bigint: true });
  const second = chunkPath(target.source, state.plan[1].fileKey);
  await unlink(second);
  assert.deepEqual(await service.states([book]), ['ready']);
  assert.equal((await service.open(book, revision, 1)).pageCount, 42);
  assert.equal(await service.chunk(book, revision, target.source.generation, 2), undefined);
  assert.deepEqual(await service.states([book]), ['pending']);
  await finish(2);
  assert.deepEqual(state.jobs.at(-1), [2]);
  await writeFile(second + '.json', '{oops');
  assert.equal(await service.chunk(book, revision, target.source.generation, 2), undefined);
  await finish(3);
  assert.deepEqual(state.jobs.at(-1), [2]);
  await writeFile(path.join(directory(target.source), 'manifest.json'), 'null');
  assert.equal(await service.open(book, revision, 1), undefined);
  await finish(4);
  assert.deepEqual(state.jobs.at(-1), []);
  state.count = 1;
  assert.equal(await service.open(book, revision, 1), undefined);
  await finish(5);
  assert.equal(state.count, 42);
  assert.equal((await stat(target.path, { bigint: true })).mtimeNs, first.mtimeNs);
});

test('inserting in a middle chunk reuses later files before and after asynchronous write-back', async t => {
  const { service, book, revision, state, finish, source } = await fixture(t);
  service.enqueue(book);
  await finish();
  const target = await service.editTarget(book, revision, 33);
  const data = await input(21);
  const newKey = key();
  const temp = target.path + '.part';
  await writeFile(temp, data);
  await publishChunk(target.source, newKey, temp, (await rendered(data)).map(p => p.geometry), hash(data));
  const logical = hash('edit');
  state.current = { physicalRevision: revision, revision: logical, stamp: 's' };
  state.count = 43;
  state.plan = [state.plan[0], { id: 2, start: 21, end: 41, fileKey: newKey },
    { ...state.plan[2], start: 42, end: 43 }];
  const pending = await service.open(book, logical, 33);
  await assert.rejects(stat(target.path), { code: 'ENOENT' });
  await assert.rejects(stat(target.path + '.json'), { code: 'ENOENT' });
  assert.equal(pending.pageCount, 43);
  assert.equal(pending.pages[41].index, 41);
  assert.equal((await service.editTarget(book, logical, 41)).chunk.id, 2);
  assert.equal((await service.editTarget(book, logical, 42)).chunk.id, 3);
  await unlink(path.join(directory(target.source), 'manifest.json'));
  await writeFile(source, await input(43));
  state.physical = localPdfRevision(await stat(source, { bigint: true }));
  state.current = { alias: logical, revision: state.physical, stamp: 'updated', edited: true, digest: hash(await readFile(source)) };
  const saved = await service.open(book, logical, 41);
  assert.deepEqual(saved, pending);
  assert.equal((await service.open(book, state.physical, 41)).generation, pending.generation);
  assert.deepEqual(state.jobs, ['inspect', [1, 2, 3]]);
});

test('an earlier reader can keep its descriptor open across a manifest change', async t => {
  const { service, book, revision, state, finish } = await fixture(t);
  service.enqueue(book);
  await finish();
  const target = await service.editTarget(book, revision, 41);
  const download = await service.chunk(book, revision, target.source.generation, 3);
  try {
    state.current = { physicalRevision: revision, revision: hash('remove'), stamp: 's' };
    state.count = 40;
    state.plan = state.plan.slice(0, 2);
    const manifest = await service.open(book, state.current.revision, 40);
    assert.equal(manifest.pageCount, 40);
    assert.equal((await stat(target.path)).size, download.size);
    assert.equal(hash(await download.handle.readFile()), download.hash);
  } finally { await download.handle.close(); }
});

test('an empty AcroForm with appearance defaults allows deleting page 226 of 228', async t => {
  const doc = await PDFDocument.create();
  for (let page = 1; page <= 228; page++) doc.addPage([page + 100, 600]);
  doc.catalog.set(PDFName.of('AcroForm'), doc.context.register(doc.context.obj({ Fields: [], DR: {} })));
  const { service, book, revision, finish } = await fixture(t, 'Library', await doc.save());
  service.enqueue(book);
  await finish();
  const target = await service.editTarget(book, revision, 226);
  const { change, files } = await editChunk(target, { page: 226, operation: 'delete' });
  assert.equal(change.pageCount, 227);
  const saved = await PDFDocument.load(await readFile(chunkPath(target.source, files[0].fileKey)));
  assert.deepEqual(saved.getPages().map(page => page.getWidth()), [321, 322, 323, 324, 325, 327, 328]);
});

for (const kind of ['field', 'orphan widget', 'XFA', 'signature flags', 'missing fields']) {
  test('chunk extraction rejects a form with ' + kind, async t => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const other = doc.addPage();
    const form = doc.context.obj({ Fields: [] });
    doc.catalog.set(PDFName.of('AcroForm'), doc.context.register(form));
    if (kind === 'field') doc.getForm().createTextField('input');
    if (kind === 'orphan widget') other.node.addAnnot(doc.context.register(doc.context.obj({ Subtype: 'Widget' })));
    if (kind === 'XFA') form.set(PDFName.of('XFA'), doc.context.obj([]));
    if (kind === 'signature flags') form.set(PDFName.of('SigFlags'), doc.context.obj(3));
    if (kind === 'missing fields') form.delete(PDFName.of('Fields'));
    const { service, book, revision, finish } = await fixture(t, 'Library', await doc.save({ updateFieldAppearances: false }));
    service.enqueue(book);
    await finish();
    await assert.rejects(service.editTarget(book, revision, 1), { code: 'unsupported' });
  });
}

test('source permissions stripped by a splitter cannot enable editing', async t => {
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.catalog.set(PDFName.of('Perms'), doc.context.obj({}));
  const { service, book, revision, finish } = await fixture(t, 'Library', await doc.save());
  assert.equal(await service.open(book, revision, 1), undefined);
  await finish();
  await assert.rejects(service.editTarget(book, revision, 1), { code: 'unsupported' });
  assert.deepEqual(await service.states([book]), ['unsupported']);
});

test('same-size replacements with restored mtime do not reuse an old source descriptor', async t => {
  const { service, book, source, original, revision, finish } = await fixture(t);
  service.enqueue(book);
  await finish();
  const modified = (await stat(source)).mtime;
  await writeFile(source + '.new', original);
  await utimes(source + '.new', modified, modified);
  await rename(source + '.new', source);
  await assert.rejects(service.open(book, revision, 1), { code: 'conflict' });
});

test('exclusive task groups span account scopes and leave capacity for unrelated jobs', async () => {
  const ran = [];
  const release = [];
  const runner = {
    size: 3, get idleSlots() { return 3 - release.length; },
    async run(task) {
      ran.push(task.type);
      await new Promise(resolve => release.push(resolve));
      return { ok: true, result: true, durationMs: 1 };
    },
  };
  const scheduler = new TaskScheduler({ runner, periodic: false, intervalMs: 5000 });
  const first = scheduler.forAccount('a');
  const second = scheduler.forAccount('b');
  for (const [account, type] of [[first, 'extract'], [second, 'sync'], [first, 'other']]) {
    account.register({ type, script: 'x', exclusiveGroup: type === 'other' ? undefined : 'pdf-chunk', plan: async () => [] });
    account.submit(type, { key: 'book', payload: null });
  }
  assert.deepEqual(ran, ['a/extract', 'a/other']);
  release.shift()();
  await delay(0);
  assert.deepEqual(ran, ['a/extract', 'a/other', 'b/sync']);
  for (const done of release.splice(0)) done();
  await scheduler.whenIdle();
  await scheduler.stop();
});
