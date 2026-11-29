import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { chromium } from 'playwright';

test('existing metadata caches upgrade in place and folder reads and writes stay scoped', async () => {
  const timestamp = '2026-11-29T00:00:00Z';
  const folder = (name) => ({ driveFolderId: name, parentFolderId: '', name, color: '', isRoot: false, trashed: false, createdAt: timestamp, updatedAt: timestamp });
  const pdfs = Array.from({ length: 1_000 }, (_, no) => ({
    driveFileId: String(no), parentFolderId: no < 120 ? 'target' : 'other', name: `book-${no}.pdf`,
    mimeType: 'application/pdf', size: 1000, md5Checksum: '', driveVersion: '1',
    createdTime: timestamp, modifiedTime: timestamp, trashed: false, updatedAt: timestamp,
  }));
  const tags = Array.from({ length: 40 }, (_, no) => ({ tagId: `tag-${no}`, name: `tag-${no}`, color: '#456789', deletedAt: '' }));
  const relations = pdfs.map((file, no) => ({ relationId: `link-${no}`, driveFileId: file.driveFileId, tagId: tags[no % tags.length].tagId, deletedAt: '' }));
  const original = {
    system: [], folders: ['target', 'other'].map(folder), pdfs, tags, pdf_tags: relations,
    bookmarks: [], reading_progress: [{ driveFileId: '0', lastPage: 7 }], viewer_state: [], sync_state: [],
  };
  const changed = {
    ...original,
    pdfs: original.pdfs.map((row) => row.driveFileId === '0' ? { ...row, parentFolderId: 'other' } : row),
    pdf_tags: [...relations, { relationId: 'link-new', driveFileId: '1', tagId: 'tag-0', deletedAt: '' }],
  };
  let requests = 0;
  const app = express();
  app.use('/modules', express.static(fileURLToPath(new URL('../../../packages/pdfit/dist', import.meta.url))));
  app.get('/', (_request, response) => response.type('html').send('<!doctype html><title>IndexedDB rendering test</title>'));
  app.get('/snapshot', (_request, response) => response.json({
    libraryInstanceId: 'render-test', schemaVersion: '1', hydratedAt: timestamp,
    snapshot: ++requests === 1 ? original : changed,
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.evaluate(async (snapshot) => {
      const stores = {
        meta: ['key', [{ key: 'hydration', schemaVersion: '4', libraryInstanceId: 'render-test' }]],
        folders: ['driveFolderId', snapshot.folders],
        pdfs: ['driveFileId', snapshot.pdfs],
        tags: ['tagId', snapshot.tags],
        pdfTags: ['relationId', snapshot.pdf_tags],
        bookmarks: ['bookmarkId', snapshot.bookmarks],
        progress: ['driveFileId', snapshot.reading_progress],
        viewerStates: ['driveFileId', snapshot.viewer_state],
        syncState: ['key', snapshot.sync_state],
      };
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('pdfit-metadata-render-test', 1);
        request.onupgradeneeded = () => {
          for (const [name, [keyPath, rows]] of Object.entries(stores)) {
            const store = request.result.createObjectStore(name, { keyPath });
            for (const row of rows) store.put(row);
          }
        };
        request.onsuccess = () => { request.result.close(); resolve(); };
        request.onerror = () => reject(request.error);
      });
    }, original);
    const result = await page.evaluate(async () => {
      const cache = await import('/modules/front/cache/metadataCache.js');
      cache.configurePdfitMetadataCache({ scope: () => 'render-test', bootstrapUrl: '/snapshot' });
      let calls = {};
      for (const [prototype, methods] of [
        [IDBObjectStore.prototype, ['getAll', 'get', 'put', 'delete', 'clear']],
        [IDBIndex.prototype, ['getAll']],
      ]) {
        for (const method of methods) {
          const original = prototype[method];
          prototype[method] = function (...args) {
            const key = (this.objectStore ? `${this.objectStore.name}.` : '') + `${this.name}.${method}`;
            calls[key] = (calls[key] ?? 0) + 1;
            return original.apply(this, args);
          };
        }
      }
      const folderTags = await cache.listCachedFolderTags('target');
      const folderReads = calls;
      calls = {};
      const same = await cache.revalidatePdfitMetadataCache();
      const sameWrites = calls;
      calls = {};
      const delta = await cache.revalidatePdfitMetadataCache();
      const deltaWrites = { ...calls };
      const otherProgress = await cache.getCachedProgress('other', 'book-0.pdf', '0');
      const refreshed = await cache.listCachedFolderTags('target');
      await cache.deleteCachedFolderTags('target');
      const cleared = await cache.listCachedFolderTags('target');
      const otherTags = await cache.listCachedBookTags('other', 'book-0.pdf', '0');
      const summaries = await cache.listCachedTagSummaries();
      const serializeChanges = (changes) => ({ ...changes, files: [...changes.files].sort(), tags: [...changes.tags].sort() });
      return {
        books: Object.keys(folderTags).length, firstTags: folderTags['0'], folderReads,
        same: serializeChanges(same), sameWrites, delta: serializeChanges(delta), deltaWrites, otherProgress,
        updatedTags: refreshed['1'], movedOut: !('0' in refreshed),
        cleared: Object.values(cleared).every((names) => names.length === 0),
        otherTags, summaryCount: summaries.reduce((total, row) => total + row.bookCount, 0),
      };
    });

    assert.equal(requests, 2);
    assert.equal(result.books, 120);
    assert.deepEqual(result.firstTags, ['tag-0']);
    assert.deepEqual(result.folderReads, {
      'meta.get': 1, 'folders.name.getAll': 1, 'pdfs.parentFolderId.getAll': 1,
      'pdfTags.driveFileId.getAll': 120, 'tags.get': 40,
    });
    assert.deepEqual(result.same, { allFolders: false, folderSummary: false, tagSummary: false, files: [], tags: [] });
    const writes = (calls) => Object.fromEntries(Object.entries(calls).filter(([key]) => /\.(put|delete|clear)$/.test(key)));
    assert.deepEqual(writes(result.sameWrites), { 'meta.put': 1 });
    assert.deepEqual(result.delta, {
      allFolders: false, folderSummary: true, tagSummary: true,
      files: ['other', 'target'], tags: ['target'],
    });
    assert.deepEqual(writes(result.deltaWrites), { 'pdfs.put': 1, 'pdfTags.put': 1, 'meta.put': 1 });
    assert.equal(result.otherProgress, 7);
    assert.deepEqual(result.updatedTags, ['tag-0', 'tag-1']);
    assert.equal(result.movedOut, true);
    assert.equal(result.cleared, true);
    assert.deepEqual(result.otherTags, ['tag-0']);
    assert.equal(result.summaryCount, 881);
  } finally {
    await browser?.close();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
