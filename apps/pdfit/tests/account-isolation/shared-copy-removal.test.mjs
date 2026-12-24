import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createFilesystemService } from '@pdfit/pdfit/server';
import { createPostgresMetadataStore } from '@pdfit/pdfit/server/postgres';
import { createInboxCopies } from '../../dist/server/book-sharing/copies.js';
import { fingerprintPdf, publishStagedPdf } from '../../dist/server/book-sharing/files.js';
import { initializeBookSharingAccount, initializeBookSharingControl } from '../../dist/server/book-sharing/schema.js';
import { createBookShareStore } from '../../dist/server/book-sharing/store.js';
import { startPostgresFixture } from './pg-fixture.mjs';

test('deleting a received copy succeeds while the disk removal finishes behind it', { timeout: 120_000 }, async () => {
  const fixture = await startPostgresFixture();
  const temp = await mkdtemp(path.join(tmpdir(), 'pdfit-copy-removal-'));
  const { pool: control, connectAdmin } = fixture;
  const [sender, recipient] = [randomUUID(), randomUUID()];
  let pool;
  try {
    await control.query(`
      CREATE TABLE pdfit_auth_user (id uuid PRIMARY KEY, email text NOT NULL);
      CREATE TABLE pdfit_account_databases (account_id text PRIMARY KEY, state text NOT NULL);
    `);
    await control.query('INSERT INTO pdfit_auth_user SELECT * FROM unnest($1::uuid[], $2::text[])',
      [[sender, recipient], ['owner@example.test', 'recipient@example.test']]);
    await control.query("INSERT INTO pdfit_account_databases SELECT value, 'ready' FROM unnest($1::text[]) AS value",
      [[sender, recipient]]);
    await initializeBookSharingControl(control);
    await control.query('CREATE DATABASE pdfit_copy_removal');
    pool = connectAdmin('pdfit_copy_removal');
    const metadata = await createPostgresMetadataStore(pool, temp);
    await initializeBookSharingAccount(pool);

    const books = path.join(temp, 'books');
    const shared = path.join(temp, 'shared');
    await Promise.all([mkdir(books), mkdir(shared)]);
    const disk = createFilesystemService(books, 'Books', undefined, true);
    const original = path.join(books, 'original.pdf');
    await writeFile(original, '%PDF-1.7\nshared book\n%%EOF');
    const material = { ...await fingerprintPdf(disk, original, new AbortController().signal, shared), name: 'shared.pdf' };
    await metadata.syncBooks([{ folder: 'Books', filename: 'original.pdf', size: material.size, modified_at: '0' }]);
    // The sender and the recipient share one database here; the resolver only has to report a live source.
    const store = createBookShareStore(control, {
      resolve: async grant => ({ sourceId: grant.sourceId ?? randomUUID(), name: grant.name, stamp: 'stamp' }),
    });
    await store.send(sender, recipient, [material], file => publishStagedPdf(file.stage, shared, file.digest));

    // Same ordering as the real service: registration and settlement share one queue,
    // and the disk worker settles right after the deletion is registered.
    let queue = Promise.resolve();
    const serial = work => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
    const operations = metadata.libraryFileOperations;
    const fileOperations = {
      withPaths: (_refs, work) => work(),
      enqueue: (ref, destination, ready) => serial(async () => {
        await ready(ref);
        const { operation } = await operations.enqueue(ref, destination);
        const [pending] = await operations.list();
        if (operation && pending) void serial(async () => {
          await unlink(disk.getFilePath(ref.folder, ref.filename)).catch(() => undefined);
          await operations.finish(pending, { status: 'applied' });
        });
      }),
    };
    const watcher = { bus: new EventEmitter(), mutateFiles: work => work() };
    const copies = createInboxCopies({ accountId: recipient, pool },
      { filesystem: disk, watcher, fileOperations }, metadata, store, shared);

    const [copy] = await copies.list();
    assert.equal(copy.name, 'shared.pdf');

    assert.equal(await copies.dismissFile(copy.folder, copy.name), true);
    await serial(() => undefined);
    await copies.check();
    assert.deepEqual(await copies.list(), []);
    assert.deepEqual(await metadata.listBooksByFolder(copy.folder), []);
    assert.deepEqual(await operations.list(), []);
  } finally {
    await pool?.end();
    await fixture.close();
    await rm(temp, { recursive: true, force: true });
  }
});
