import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPostgresMetadataStore } from '@pdfit/pdfit/server/postgres';
import { initializeBookSharingAccount, initializeBookSharingControl } from '../../dist/server/book-sharing/schema.js';
import { adoptSharedBook, cleanSharingStorage, createBookShareStore, readSharedProgress, saveSharedProgress } from '../../dist/server/book-sharing/store.js';
import { fingerprintPdf, publishStagedPdf, sharedPdfPath } from '../../dist/server/book-sharing/files.js';
import { localPdfRevision, localPdfStat, createFilesystemService } from '@pdfit/pdfit/server';
import { createShareSourceResolver, registerShareSource } from '../../dist/server/book-sharing/sources.js';
import { EventEmitter } from 'node:events';
import { createBookShareRouter } from '../../dist/server/book-sharing/router.js';
import { createInboxCopies } from '../../dist/server/book-sharing/copies.js';
import { createSharedBookUpload } from '../../dist/server/book-sharing/upload.js';
import { parseShareBooks, parseShareBooksResponse } from '@pdfit/pdfit/common/protocol/book-sharing';
import { startPostgresFixture } from './pg-fixture.mjs';

test('sharing accepts only one explicit PDF and rejects legacy tag requests', () => {
  const recipient = randomUUID();
  const book = { kind: 'book', folder: 'Books', filename: 'original.pdf', recipient };
  assert.deepEqual(parseShareBooks(book), book);
  assert.equal(parseShareBooks({ kind: 'tag', tag: 'course', recipient }), null);
  assert.equal(parseShareBooks({ ...book, tag: 'course' }), null);
  assert.equal(parseShareBooks({ ...book, kind: 'tag', tag: 'course' }), null);
  assert.deepEqual(parseShareBooksResponse({ count: 1 }), { count: 1 });
  assert.equal(parseShareBooksResponse({ count: 2 }), null);
});

function submitShare(router, body) {
  return new Promise((resolve, reject) => {
    const response = Object.assign(new EventEmitter(), {
      status(code) { this.code = code; return this; },
      json(data) { resolve({ code: this.code, data }); },
    });
    router.handle({ method: 'POST', url: '/', body }, response, reject);
  });
}

test('the router rejects a tag before looking up recipients or staging a PDF', async () => {
  const router = createBookShareRouter({ accountId: randomUUID() }, {}, {
    recipientExists() { assert.fail('unexpected recipient lookup'); },
  });
  assert.deepEqual(await submitShare(router, { kind: 'tag', tag: 'course', recipient: randomUUID() }),
    { code: 400, data: { error: 'INVALID_SHARE' } });
});

test('individual immutable PDFs and matching uploads retain the recipient progress', async () => {
  const fixture = await startPostgresFixture();
  const temp = await mkdtemp(path.join(tmpdir(), 'pdfit-book-sharing-'));
  const { pool: control, connectAdmin } = fixture;
  const [sender, recipient, other] = Array.from({ length: 3 }, () => randomUUID());
  const [source, target, unrelated] = ['pdfit_share_sender', 'pdfit_share_target', 'pdfit_share_other'];
  const tenantPools = [];
  try {
    await control.query(`
      CREATE TABLE pdfit_auth_user (id uuid PRIMARY KEY, email text NOT NULL);
      CREATE TABLE pdfit_account_databases (account_id text PRIMARY KEY, state text NOT NULL);
    `);
    await control.query('INSERT INTO pdfit_auth_user SELECT * FROM unnest($1::uuid[], $2::text[])',
      [[sender, recipient, other], ['owner@example.test', 'recipient@example.test', 'third@example.test']]);
    await control.query("INSERT INTO pdfit_account_databases SELECT value, 'ready' FROM unnest($1::text[]) AS value",
      [[sender, recipient, other]]);
    await initializeBookSharingControl(control);
    for (const db of [source, target, unrelated]) {
      await control.query('CREATE DATABASE ' + db);
      tenantPools.push(connectAdmin(db));
    }
    const [a, b, c] = tenantPools;
    const [senderStore, recipientStore, thirdStore] = await Promise.all(tenantPools.map(async (pool) => {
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
    const signal = new AbortController().signal;
    const capture = async () => ({ ...await fingerprintPdf(fs, path.join(books, 'original.pdf'), signal, shared), name: 'original.pdf' });
    const store = createBookShareStore(control);
    assert.deepEqual(await store.recipients(sender), [
      { id: recipient, email: 'recipient@example.test' }, { id: other, email: 'third@example.test' },
    ]);
    const liveStore = createBookShareStore(control, {
      resolve: createShareSourceResolver(async accountId => {
        assert.ok(accountId === sender || accountId === other);
        return { scope: { pool: accountId === sender ? a : c, booksRoot: books }, release() {} };
      }, 'Books'),
    });
    const router = createBookShareRouter({ accountId: sender, pool: a }, fs, store, shared);
    const request = { kind: 'book', folder: 'Books', filename: 'original.pdf', recipient };
    assert.deepEqual(await submitShare(router, { ...request, filename: 'missing.pdf' }),
      { code: 404, data: { error: 'BOOK_UNAVAILABLE' } });
    assert.deepEqual(await submitShare(router, request), { code: 201, data: { count: 1 } });
    const { outgoing: sent } = await store.list(sender, a);
    assert.equal(sent.length, 1);
    assert.equal(await store.revoke(sender, sent[0].id, shared), true);
    const first = await capture();
    const second = await capture();
    const publish = file => publishStagedPdf(file.stage, shared, file.digest);
    await Promise.all([store.send(sender, recipient, first, publish), store.send(sender, recipient, second, publish)]);
    assert.deepEqual(await readdir(shared), [first.digest + '.pdf']);
    assert.equal((await store.list(sender, a)).outgoing.length, 1);

    const { incoming: [entry] } = await store.list(recipient, b);
    assert.equal(entry.name, 'original.pdf');
    assert.equal(entry.fromEmail, 'owner@example.test');
    assert.equal(entry.size, input.length);
    assert.equal(Object.hasOwn(entry, 'digest'), false);
    assert.equal(await store.find(other, entry.id), undefined);
    assert.deepEqual((await store.list(other, c)).incoming, []);
    await store.send(other, recipient, await capture(), publish);
    const { incoming: bothSenders } = await store.list(recipient, b);
    assert.deepEqual(bothSenders.map(book => book.fromEmail).sort(), ['owner@example.test', 'third@example.test']);
    const otherGrant = bothSenders.find(book => book.from === other);
    assert.equal((await store.find(recipient, otherGrant.id)).name, entry.name);
    const { outgoing: [sentByOther] } = await store.list(other, c);
    assert.equal(await store.revoke(other, sentByOther.id, shared), true);
    const book = await store.find(recipient, entry.id);
    assert.equal(await liveStore.find(recipient, entry.id), undefined);
    await liveStore.refreshIncoming(recipient);
    assert.equal((await liveStore.find(recipient, entry.id)).id, entry.id);
    await writeFile(path.join(books, 'original.pdf'), '%PDF-1.7\nreplacement\n%%EOF');
    assert.deepEqual(await readFile(sharedPdfPath(shared, first.digest)), input);
    assert.equal((await liveStore.find(recipient, entry.id)).digest, first.digest);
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

    const origin = path.join(books, 'original.pdf');
    await writeFile(origin, input);
    const sourceId = await registerShareSource(a, 'Books', 'original.pdf');
    await liveStore.send(sender, other, { ...await capture(), sourceId }, publish);
    const { incoming: [live] } = await liveStore.list(other, c);
    assert.equal(live.name, 'original.pdf');

    const inboxRoot = path.join(temp, 'recipient');
    await mkdir(inboxRoot);
    const disk = createFilesystemService(inboxRoot, 'Books', undefined, true);
    const watcher = { bus: new EventEmitter(), mutateFiles: work => work() };
    const fileOperations = {
      withPaths: (refs, work) => work(),
      async enqueue(ref, destination, ready) {
        await ready(ref);
        await thirdStore.libraryFileOperations.enqueue(ref, destination);
      },
    };
    const mountInbox = (filesystem = disk) => createInboxCopies({ accountId: other, pool: c },
      { filesystem, watcher, fileOperations }, thirdStore, liveStore, shared);
    // Model a NAS that publishes its final modification time when the writer closes.
    const finalized = new Date('2026-12-16T17:53:49.000Z');
    const targetPath = disk.getFilePath('공유함', 'original (2).pdf');
    let writerClosed = false;
    const copies = mountInbox({ ...disk, volume: { ...disk.volume, async run(operation) {
      const result = await disk.volume.run(operation);
      if (result?.writeFile && !writerClosed) {
        const close = result.close.bind(result);
        result.close = async () => {
          await close();
          await utimes(targetPath, finalized, finalized);
          writerClosed = true;
        };
      }
      return result;
    } } });
    await saveSharedProgress(c, await liveStore.find(other, live.id), 3);
    await disk.createFolder('공유함');
    await writeFile(disk.getFilePath('공유함', live.name), 'private');
    const [[copy], same] = await Promise.all([copies.list(), copies.list()]);
    assert.deepEqual([copy], same);
    assert.equal(copy.name, 'original (2).pdf');
    assert.equal(copy.modified_at, finalized.toISOString());
    assert.equal(await readFile(disk.getFilePath(copy.folder, live.name), 'utf8'), 'private');
    const ref = { folder: copy.folder, filename: copy.name };
    assert.deepEqual(await readFile(disk.getFilePath(copy.folder, copy.name)), input);
    assert.equal(await thirdStore.getProgress(copy.folder, copy.name), 3);
    assert.equal((await thirdStore.getViewerState(copy.folder, copy.name)).page, 3);
    assert.deepEqual(copy.tags, []);
    // An older copy was catalogued one second early. Hold the original grant and reading state.
    const stale = new Date(finalized.getTime() - 1000).toISOString();
    const markStale = () => c.query('UPDATE books SET modified_at=$3 WHERE (folder,filename)=($1,$2)',
      [ref.folder, ref.filename, stale]);
    const expected = createHash('sha256').update('book:' + input.length + ':' + finalized.getTime()).digest('hex');
    const copyRevision = async () => (await thirdStore.readerCatalog.book(ref)).revision;
    await markStale();
    assert.notEqual(await copyRevision(), expected);
    await Promise.all([copies.prepareRead(ref.folder, ref.filename), copies.prepareRead(ref.folder, ref.filename)]);
    assert.equal(await copyRevision(), expected);
    assert.equal(await thirdStore.getProgress(ref.folder, ref.filename), 3);
    assert.equal((await copies.list())[0].id, copy.id);

    const checkReopened = async () => {
      const reopened = mountInbox();
      await reopened.check();
      await reopened.prepareRead(ref.folder, ref.filename);
      return (await reopened.list())[0].modified_at;
    };
    await markStale();
    const different = Buffer.from(input);
    different[10] ^= 1;
    await writeFile(targetPath, different);
    await utimes(targetPath, finalized, finalized);
    assert.equal(await checkReopened(), stale);
    await writeFile(targetPath, input);
    await utimes(targetPath, finalized, finalized);
    await c.query("INSERT INTO pdf_page_edit_versions VALUES ($1,$2,'edited')", [ref.folder, ref.filename]);
    assert.equal(await checkReopened(), stale);
    await c.query('DELETE FROM pdf_page_edit_versions WHERE (folder,filename)=($1,$2)', [ref.folder, ref.filename]);
    assert.equal(await checkReopened(), finalized.toISOString());
    await thirdStore.addTag(copy.folder, copy.name, 'mine');
    await thirdStore.setFavorite(copy.folder, copy.name, true);
    await thirdStore.bookComments.createBookComment(ref, { id: randomUUID(), body: 'mine' });
    assert.deepEqual((await copies.list())[0].tags, ['mine']);
    assert.deepEqual(await thirdStore.bookComments.listBookCommentCounts([ref]), [1]);
    assert.deepEqual(await senderStore.bookComments.listBookCommentCounts([{ folder: 'Books', filename: live.name }]), [0]);
    assert.deepEqual(await senderStore.listBookTags('Books', live.name), ['course']);
    await mkdir(path.join(inboxRoot, 'Local'));
    await rename(disk.getFilePath(copy.folder, copy.name), disk.getFilePath('Local', 'mine.pdf'));
    await thirdStore.relocateBook(copy.folder, copy.name, 'Local', {
      name: 'mine.pdf', size: copy.size, modifiedAt: copy.modified_at,
    });
    const [localCopy] = await copies.list();
    assert.equal(localCopy.name, 'mine.pdf');
    assert.deepEqual(localCopy.tags, ['mine']);
    assert.deepEqual(await thirdStore.bookComments.listBookCommentCounts([{folder:'Local',filename:'mine.pdf'}]), [1]);

    const nested = path.join(books, 'nested');
    await mkdir(nested);
    const moved = path.join(nested, 'renamed.pdf');
    await rename(origin, moved);
    const movedInfo = await stat(moved);
    await senderStore.relocateBook('Books', 'original.pdf', 'nested', {
      name: 'renamed.pdf', size: movedInfo.size, modifiedAt: movedInfo.mtime.toISOString(),
    });
    assert.equal((await liveStore.find(other, live.id)).name, 'original.pdf');

    const edited = Buffer.from('%PDF-1.7\\nintentional PDFit page edit\\n%%EOF');
    await writeFile(moved, edited);
    const sourceFs = createFilesystemService(books, 'Books', undefined, true);
    const revision = localPdfRevision(await localPdfStat(sourceFs.volume, moved, sourceFs.checkLocalPath));
    await a.query('INSERT INTO pdf_page_edit_versions VALUES ($1,$2,$3)', ['nested', 'renamed.pdf', revision]);
    assert.equal((await liveStore.find(other, live.id)).versionId, live.versionId);
    await liveStore.refreshIncoming(other);
    const updated = await liveStore.find(other, live.id);
    assert.equal(updated.versionId, live.versionId);
    assert.deepEqual(await readFile(sharedPdfPath(shared, updated.digest)), input);
    assert.equal(await liveStore.match(other, updated.digest), updated.versionId);

    await writeFile(moved, '%PDF-1.7\\nexternal replacement\\n%%EOF');
    // External changes cannot publish bytes or revoke an immutable grant.
    assert.equal((await liveStore.find(other, live.id)).digest, updated.digest);
    assert.deepEqual(await readFile(sharedPdfPath(shared, updated.digest)), input);
    // A pending disk deletion must not revoke an immutable grant. If the
    // worker rejects it, keep the original source id and the recipient copy.
    const sourceRef = {folder:'nested',filename:'renamed.pdf'};
    const {operation:deleting} = await senderStore.libraryFileOperations.enqueue(sourceRef,null);
    assert.equal((await liveStore.find(other,live.id)).versionId,live.versionId);
    await senderStore.libraryFileOperations.finish(deleting,{status:'source-changed',size:input.length,modifiedAt:'0'});
    assert.equal((await liveStore.find(other,live.id)).versionId,live.versionId);
    await a.query("UPDATE books SET available = false WHERE (folder,filename) = ('nested','renamed.pdf')");
    await writeFile(moved, input);
    await a.query("UPDATE books SET available = true WHERE (folder,filename) = ('nested','renamed.pdf')");
    assert.equal(await liveStore.find(other, live.id), undefined);
    assert.deepEqual((await liveStore.list(other, c)).incoming, []);

    watcher.bus.emit('change', 'folders-changed');
    await copies.check();
    assert.deepEqual(await thirdStore.listFavoriteBooks(), []);
    assert.deepEqual(await thirdStore.listBooksByTag('mine'), []);
    assert.deepEqual(await copies.list(), []);
    assert.equal(await readFile(disk.getFilePath(copy.folder, live.name), 'utf8'), 'private');

    // A fresh PDFit upload at the old name starts with a new source identity.
    await senderStore.purgeFile('nested', 'renamed.pdf');
    await senderStore.syncBooks([{ folder: 'nested', filename: 'renamed.pdf', size: input.length,
      modified_at: (await stat(moved)).mtime.toISOString() }]);
    const replacement = await fingerprintPdf(sourceFs, moved, signal, shared);
    const replacementId = await registerShareSource(a, 'nested', 'renamed.pdf');
    await liveStore.send(sender, other, { ...replacement, name: 'renamed.pdf', sourceId: replacementId }, publish);
    const { incoming: [renamed] } = await liveStore.list(other, c);
    const [fresh] = await copies.list();
    assert.equal(fresh.name, 'renamed.pdf');
    const forwarded = await fingerprintPdf(disk, disk.getFilePath(fresh.folder, fresh.name), signal, shared);
    const forwardedSource = await registerShareSource(c, fresh.folder, fresh.name);
    await liveStore.send(other, recipient, { ...forwarded, name: fresh.name, sourceId: forwardedSource }, publish);
    const forwardedId = (await liveStore.incoming(recipient))[0].id;
    assert.ok(await liveStore.find(recipient, forwardedId));
    await mkdir(path.join(books, 'moved-folder'));
    await rename(moved, path.join(books, 'moved-folder', 'renamed.pdf'));
    await senderStore.relocateFolder('nested', 'moved-folder');
    assert.equal((await liveStore.find(other, renamed.id)).name, 'renamed.pdf');
    assert.equal(await liveStore.revoke(sender, renamed.id, shared), true);
    assert.equal(await liveStore.find(recipient, forwardedId), undefined);
    await copies.check();
    assert.deepEqual(await thirdStore.listBooksByFolder(fresh.folder), []);
    assert.equal(await recipientStore.getProgress(local.folder, local.filename), 7);
    const movedSource = path.join(books, 'moved-folder', 'renamed.pdf');
    const shareAgain = async () => liveStore.send(sender, other, {
      ...await fingerprintPdf(sourceFs, movedSource, signal, shared), name: 'again.pdf', sourceId: replacementId,
    }, publish);
    await shareAgain();
    const [receivedCopy] = await copies.list();
    const outgoing = () => liveStore.outgoing(sender, a, 'moved-folder', 'renamed.pdf');
    assert.deepEqual(await outgoing(), [{ id: other, email: 'third@example.test', grantId: receivedCopy.id }]);
    assert.deepEqual(await liveStore.outgoing(sender, a, 'nested', 'renamed.pdf'), []);
    await liveStore.send(sender, recipient, {
      ...await fingerprintPdf(sourceFs, movedSource, signal, shared), name: 'again.pdf', sourceId: replacementId,
    }, publish);
    const remaining = (await outgoing()).find(row => row.id === recipient);
    assert.ok(remaining);
    assert.equal((await outgoing()).length, 2);
    assert.equal(await liveStore.revoke(recipient, receivedCopy.id, shared, 'recipient'), false);
    assert.equal(await liveStore.revoke(sender, receivedCopy.id, shared, 'recipient'), false);
    assert.equal(await liveStore.revoke(other, receivedCopy.id, shared), false);
    assert.equal(await copies.dismissFile('공유함', 'original.pdf'), false);
    assert.ok(await copies.dismiss(receivedCopy.id));
    assert.deepEqual(await copies.list(), []);
    assert.equal(await liveStore.find(other, receivedCopy.id), undefined);
    assert.deepEqual(await outgoing(), [remaining]);
    assert.ok(await liveStore.find(recipient, remaining.grantId));
    assert.deepEqual(await readFile(movedSource), input);
    assert.deepEqual(await readFile(sharedPdfPath(shared, first.digest)), input);
    assert.ok(await liveStore.revoke(sender, remaining.grantId, shared));
    assert.deepEqual(await outgoing(), []);
    await shareAgain();
    const [dismissed] = await copies.list();
    assert.notEqual(dismissed.id, receivedCopy.id);
    assert.equal(await liveStore.revoke(other, receivedCopy.id, shared, 'recipient'), false);
    assert.ok(await liveStore.find(other, dismissed.id));
    assert.equal(await copies.dismissFile(dismissed.folder, dismissed.name), true);
    assert.deepEqual(await copies.list(), []);
    assert.equal(await liveStore.find(other, dismissed.id), undefined);
    assert.deepEqual(await outgoing(), []);
    await shareAgain();
    const [owned] = await copies.list();
    await thirdStore.addTag(owned.folder, owned.name, 'retained');
    const ownedRef = { folder: owned.folder, filename: owned.name };
    await thirdStore.bookComments.createBookComment(ownedRef, { id: randomUUID(), body: 'retained' });
    const stage = disk.getFilePath('Books', 'upload.part');
    await writeFile(stage, input);
    const promote = createSharedBookUpload({ accountId: other, pool: c }, disk, thirdStore, liveStore);
    assert.equal(await promote(stage, { ...local, folder: 'Books' }, () => assert.fail('duplicate')), null);
    assert.deepEqual(await copies.list(), []);
    assert.equal(await copies.dismissFile(owned.folder, owned.name), false);
    assert.ok(await liveStore.revoke(sender, owned.id, shared));
    await copies.check();
    assert.deepEqual(await thirdStore.listBookTags(owned.folder, owned.name), ['retained']);
    assert.deepEqual(await thirdStore.bookComments.listBookCommentCounts([ownedRef]), [1]);
    assert.deepEqual(await readFile(disk.getFilePath(owned.folder, owned.name)), input);
    await rm(path.join(books, 'moved-folder', 'renamed.pdf'));
    await senderStore.purgeFile('moved-folder', 'renamed.pdf');
    assert.equal(await liveStore.find(other, renamed.id), undefined);
  } finally {
    await Promise.allSettled(tenantPools.map(pool => pool.end()));
    await fixture.close();
    await rm(temp, { recursive: true, force: true });
  }
});
