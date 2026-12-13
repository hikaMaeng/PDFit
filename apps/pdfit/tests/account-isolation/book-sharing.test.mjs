import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPostgresMetadataStore } from '@pdfit/pdfit/server/postgres';
import { initializeBookSharingAccount, initializeBookSharingControl } from '../../dist/server/book-sharing/schema.js';
import { adoptSharedBook, cleanSharingStorage, createBookShareStore, readSharedProgress, saveSharedProgress, selectShareBooks } from '../../dist/server/book-sharing/store.js';
import { fingerprintPdf, publishStagedPdf, sharedPdfPath } from '../../dist/server/book-sharing/files.js';
import { createSharedBookUpload } from '../../dist/server/book-sharing/upload.js';
import { startPostgresFixture } from './pg-fixture.mjs';

test('tag snapshots grant individual immutable PDFs, and matching uploads retain the recipient progress', async () => {
  const fixture = await startPostgresFixture();
  const temp = await mkdtemp(path.join(tmpdir(), 'pdfit-book-sharing-'));
  const { pool: control, connectAdmin } = fixture;
  const [sender, recipient, other] = Array.from({ length: 3 }, () => randomUUID());
  const [source, target, unrelated] = ['pdfit_share_sender', 'pdfit_share_target', 'pdfit_share_other'];
  const tenantPools = [];
  try {
    await control.query(`
      CREATE TABLE pdfit_auth_user (id uuid PRIMARY KEY);
      CREATE TABLE pdfit_account_databases (account_id text PRIMARY KEY, state text NOT NULL);
    `);
    await control.query('INSERT INTO pdfit_auth_user SELECT * FROM unnest($1::uuid[])', [[sender, recipient, other]]);
    await control.query("INSERT INTO pdfit_account_databases SELECT value, 'ready' FROM unnest($1::text[]) AS value",
      [[sender, recipient, other]]);
    await initializeBookSharingControl(control);
    for (const db of [source, target, unrelated]) {
      await control.query('CREATE DATABASE ' + db);
      tenantPools.push(connectAdmin(db));
    }
    const [a, b, c] = tenantPools;
    const [senderStore, recipientStore] = await Promise.all(tenantPools.map(async (pool) => {
      const metadata = await createPostgresMetadataStore(pool, temp);
      await initializeBookSharingAccount(pool);
      return metadata;
    }));
    const books = path.join(temp, 'books');
    const shared = path.join(temp, 'shared');
    await Promise.all([mkdir(books), mkdir(shared)]);
    const fs = { volume: { run: operation => operation() }, getFilePath: (_folder, name) => path.join(books, name) };
    const input = Buffer.from('%PDF-1.7\ninitial book\n%%EOF');
    const staged = path.join(books, 'stage.part');
    await writeFile(path.join(books, 'original.pdf'), input);
    await senderStore.syncBooks([{ folder: 'Books', filename: 'original.pdf', size: input.length, modified_at: '0' }]);
    await senderStore.addTag('Books', 'original.pdf', 'course');
    const captured = await selectShareBooks(a, { kind: 'tag', tag: 'course' });
    await senderStore.syncBooks([{ folder: 'Books', filename: 'later.pdf', size: 1, modified_at: '0' }]);
    await senderStore.addTag('Books', 'later.pdf', 'course');
    assert.deepEqual(captured, [{ folder: 'Books', filename: 'original.pdf' }]);
    assert.equal((await selectShareBooks(a, { kind: 'tag', tag: 'course' })).length, 2);

    const signal = new AbortController().signal;
    const capture = async () => ({ ...await fingerprintPdf(fs, path.join(books, 'original.pdf'), signal, shared), name: 'original.pdf' });
    const store = createBookShareStore(control);
    const first = await capture();
    const second = await capture();
    const publish = file => publishStagedPdf(file.stage, shared, file.digest);
    await Promise.all([store.send(sender, recipient, [first], publish), store.send(sender, recipient, [second], publish)]);
    assert.deepEqual(await readdir(shared), [first.digest + '.pdf']);
    assert.equal((await store.list(sender, a)).outgoing.length, 1);

    const { incoming: [entry] } = await store.list(recipient, b);
    assert.equal(entry.name, 'original.pdf');
    assert.equal(Object.hasOwn(entry, 'digest'), false);
    assert.equal(await store.find(other, entry.id), undefined);
    assert.deepEqual((await store.list(other, c)).incoming, []);
    const book = await store.find(recipient, entry.id);
    await writeFile(path.join(books, 'original.pdf'), '%PDF-1.7\nreplacement\n%%EOF');
    assert.deepEqual(await readFile(sharedPdfPath(shared, first.digest)), input);
    await saveSharedProgress(b, book, 7);
    assert.equal(await readSharedProgress(b, book), 7);
    assert.equal(await readSharedProgress(c, book), null);

    await writeFile(staged, input);
    const stageInfo = await stat(staged);
    const local = { folder: 'Inbox', filename: 'renamed.pdf', size: input.length, modified_at: stageInfo.mtime.toISOString() };
    const upload = createSharedBookUpload({ accountId: recipient, pool: b }, fs, recipientStore, store);
    assert.equal(await upload(staged, local, async () => {
      await rename(staged, path.join(books, local.filename));
      return local;
    }), local);
    assert.equal(await recipientStore.getProgress(local.folder, local.filename), 7);
    assert.deepEqual((await store.list(recipient, b)).incoming, []);
    await writeFile(staged, input);
    assert.equal(await upload(staged, { ...local, filename: 'different.pdf' }, async () => {
      assert.fail('The duplicate upload must leave the adopted PDF in place.');
    }), null);

    const { outgoing: [grant] } = await store.list(sender, a);
    assert.equal(await store.revoke(other, grant.id, shared), false);
    assert.equal(await store.revoke(sender, grant.id, shared), true);
    assert.equal(await store.find(recipient, entry.id), undefined);
    assert.deepEqual(await readFile(path.join(books, local.filename)), input);
    assert.deepEqual(await readdir(shared), []);
    const abandoned = path.join(shared, randomUUID() + '.part');
    await writeFile(abandoned, 'abandoned snapshot');
    await cleanSharingStorage(control, shared);
    assert.deepEqual(await readdir(shared), []);
  } finally {
    await Promise.allSettled(tenantPools.map(pool => pool.end()));
    await fixture.close();
    await rm(temp, { recursive: true, force: true });
  }
});
