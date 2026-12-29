import test from 'node:test';
import assert from 'node:assert/strict';
import { ReaderCatalog } from '../dist/server/postgres/readerCatalog.js';
import { createPageEditCoordinator } from '../dist/server/pdf-page-edit/coordinator.js';
import { catalogRevision } from '../dist/server/pdf-page-edit/localFile.js';
import { createLibraryFileOperations } from '../dist/server/services/libraryFileOperations.js';
import { createBookstoreLinksService } from '../dist/server/bookstore-links/service.js';

// A second server on the production database must leave the shared backlogs to the process that plans.
for (const mode of ['off', 'on']) test(`with background tasks ${mode}, a refresh and a wake ${mode === 'off' ? 'leave' : 'submit'} the backlog`, async (t) => {
  const before = process.env.PDFIT_BACKGROUND_TASKS;
  process.env.PDFIT_BACKGROUND_TASKS = mode;
  t.after(() => { if (before === undefined) delete process.env.PDFIT_BACKGROUND_TASKS; else process.env.PDFIT_BACKGROUND_TASKS = before; });
  const submitted = [];
  const scheduler = { register() {}, submit(type) { submitted.push(type); return 'queued'; } };
  const file = { folder: 'Library', filename: 'a.pdf' };
  const operations = createLibraryFileOperations({ list: async () => [{ id: '1', source: file, destination: null }] }, {}, {}, scheduler);
  await operations.retry();
  createBookstoreLinksService({ ready: async () => ['a.pdf'] }, scheduler).wake();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(submitted.length, mode === 'off' ? 0 : 2);
});

// The owning process stores a file identity that another machine cannot reproduce.
for (const mode of ['off', 'on']) test(`with background tasks ${mode}, an edited book keeps its viewer token separate from the file stamp`, async (t) => {
  const before = process.env.PDFIT_BACKGROUND_TASKS;
  process.env.PDFIT_BACKGROUND_TASKS = mode;
  t.after(() => { if (before === undefined) delete process.env.PDFIT_BACKGROUND_TASKS; else process.env.PDFIT_BACKGROUND_TASKS = before; });
  const row = { size: '800', modified_at: new Date(1700000000000).toISOString(), registered_at: null, revision: 'stored', pending: false };
  const catalog = new ReaderCatalog({ query: async () => ({ rows: [row] }) });
  const book = { folder: 'Library', filename: 'a.pdf' };
  const current = await catalog.book(book);
  assert.equal(current.revision, 'stored');
  assert.equal(current.fileRevision, catalogRevision(800, 1700000000000));
  if (mode === 'on') return;
  const untouched = () => assert.fail('a refused edit touched the library or the journal');
  const edits = createPageEditCoordinator({ volume: { run: untouched }, getFilePath: untouched }, { pending: untouched, begin: untouched },
    () => undefined, untouched, untouched, catalog);
  await assert.rejects(edits.saveChunk({ editTarget: untouched }, book, 'stored', { operation: 'delete', page: 1, pageCount: 1 }), { code: 'unsupported' });
});
