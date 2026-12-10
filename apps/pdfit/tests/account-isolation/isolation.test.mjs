import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from 'pg';
import { WorkspaceMemoryCache } from '@pdfit/pdfit/server';
import { createAccountDatabaseProvisioner, createAccountScopeRegistry } from '../../dist/server/accounts/index.js';
import { createSharedFolderJournal, initializeSharedFileProjection } from '../../dist/server/shared-folders/index.js';
import { createSharedPdfSource } from '../../dist/server/shared-folders/source.js';
import { createAccountLibrary, SharedSourceForbiddenError } from '../../dist/server/shared-folders/accountLibrary.js';
import { createJournalFixturePool, startPostgresFixture } from './pg-fixture.mjs';

test('an account shares one memory cache and disposal cannot affect another account', () => {
  const first = new WorkspaceMemoryCache();
  const second = new WorkspaceMemoryCache();
  const folderA = first.namespace('folders');
  const sameFolderA = first.namespace('folders');
  const folderB = second.namespace('folders');
  const pdfA = first.namespace('pdf');
  folderA.set('same', 'A');
  folderB.set('same', 'B');
  pdfA.set('same', 'PDF');
  assert.equal(sameFolderA.get('same'), 'A');
  pdfA.clear();
  assert.equal(folderA.get('same'), 'A');
  first.dispose();
  sameFolderA.set('late', 'A');
  assert.equal(folderA.size, 0);
  assert.equal(folderB.get('same'), 'B');
});

test('two databases isolate identical keys while a shared source converges', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'pdfit-account-integration-'));
  let pg, scopes, journalPool;
  try {
    pg = await startPostgresFixture();
    const { pool, connection, connectAdmin, database } = pg;
    const secret = randomBytes(48).toString('hex');
    const rootId = 'fixture-root';
    const a = 'fixture-account-a';
    const b = 'fixture-account-b';
    const root = path.join(temp, 'source');
    await mkdir(path.join(root, 'shared'), { recursive: true });
    await mkdir(path.join(root, 'exclusive'));
    await writeFile(path.join(root, 'shared', 'same.pdf'), 'revision-one');
    await writeFile(path.join(root, 'exclusive', 'a-only.pdf'), 'a-only');

    const provisioner = createAccountDatabaseProvisioner({
      admin: pool, connectAdmin, secret, initializeAccount: initializeSharedFileProjection,
    });
    await provisioner.initialize();
    await Promise.all([provisioner.provision(a), provisioner.provision(b), provisioner.provision(a)]);
    scopes = createAccountScopeRegistry({
      control: pool, connection, secret,
      accountsRoot: path.join(temp, 'accounts'),
    });
    const [scopeA, scopeB] = await Promise.all([scopes.get(a), scopes.get(b)]);
    assert.notEqual(scopeA.database, scopeB.database);
    assert.notEqual(scopeA.role, scopeB.role);
    assert.notEqual(scopeA.cacheRoot, scopeB.cacheRoot);
    assert.notEqual(scopeA.assetsRoot, scopeB.assetsRoot);
    assert.notEqual(scopeA.accountRoot, scopeB.accountRoot);
    for (const scope of [scopeA, scopeB]) {
      assert.equal(scope.cacheRoot, path.join(scope.accountRoot, 'cache'));
      assert.equal(scope.assetsRoot, path.join(scope.accountRoot, 'assets'));
      assert.equal(scope.booksRoot, path.join(scope.accountRoot, 'books'));
    }
    for (const [scope, other] of [[scopeA, scopeB], [scopeB, scopeA]]) {
      for (const target of [other.database, database]) {
        const client = new Client({ ...scope.pool.options, password: scope.pool.options.password, database: target });
        try {
          await assert.rejects(client.connect(), { code: '42501' });
        } finally {
          await client.end();
        }
      }
      await assert.rejects(scope.pool.query('CREATE TABLE public.unexpected_table (id integer)'), { code: '42501' });
    }
    await createSharedFolderJournal(pool).initialize();
    journalPool = await createJournalFixturePool(pg);
    const journal = createSharedFolderJournal(journalPool);
    let source = await createSharedPdfSource(rootId, root, journal);
    const grants = new Map([[a, { prefix: '', writable: true }], [b, { prefix: 'shared', writable: false }]]);
    const library = createAccountLibrary({ rootId, journal, accountScope: scopes.get, grantFor: async (id) => grants.get(id) ?? null });
    await source.refresh();
    const reads = () => Promise.all([library.read(a, 'same-key'), library.read(b, 'same-key')]);
    const [initialA, initialB] = await reads();
    assert.deepEqual(initialA.files.map((file) => file.path), ['exclusive/a-only.pdf', 'shared/same.pdf']);
    assert.deepEqual(initialB.files.map((file) => file.path), ['shared/same.pdf']);
    await assert.rejects(library.read('unassigned', 'same-key'), SharedSourceForbiddenError);
    await assert.rejects(library.setLabel(b, 'exclusive/a-only.pdf', 'forbidden'), SharedSourceForbiddenError);
    await assert.rejects(library.authorizeSourceWrite(b, 'shared/same.pdf'), SharedSourceForbiddenError);
    await assert.rejects(library.authorizeSourceWrite(a, '../outside.pdf'), TypeError);

    await Promise.all([
      library.setLabel(a, 'shared/same.pdf', 'A private label'),
      library.setLabel(b, 'shared/same.pdf', 'B private label'),
      library.writeCache(a, 'same-key', Buffer.from('A cache')),
      library.writeCache(b, 'same-key', Buffer.from('B cache')),
    ]);
    await library.authorizeSourceWrite(a, 'shared/same.pdf');
    await writeFile(path.join(root, 'shared', 'same.pdf'), 'revision-two');
    await writeFile(path.join(root, 'shared', 'new.pdf'), 'added by A');
    await source.refresh();
    const [editedA, editedB] = await reads();
    assert.equal(editedA.cache.toString(), 'A cache');
    assert.equal(editedB.cache.toString(), 'B cache');
    const aEdited = editedA.files.find(({ path }) => path === 'shared/same.pdf');
    const bEdited = editedB.files.find(({ path }) => path === 'shared/same.pdf');
    assert.notEqual(aEdited.revision, initialA.files.find(({ path }) => path === 'shared/same.pdf').revision);
    assert.equal(aEdited.revision, bEdited.revision);
    assert.equal(aEdited.label, 'A private label');
    assert.equal(bEdited.label, 'B private label');
    assert.ok(editedA.files.find(({ path }) => path === 'shared/new.pdf'));
    assert.ok(editedB.files.find(({ path }) => path === 'shared/new.pdf'));

    const unavailable = path.join(temp, 'source-offline');
    await rename(root, unavailable);
    await assert.rejects(source.refresh());
    assert.ok((await library.read(b, 'same-key')).files.find(({ path }) => path === 'shared/new.pdf'));
    await rename(unavailable, root);
    await rm(path.join(root, 'shared', 'new.pdf'));
    source = await createSharedPdfSource(rootId, root, journal);
    await source.refresh();
    const [deletedA, deletedB] = await reads();
    assert.ok(!deletedA.files.find(({ path }) => path === 'shared/new.pdf'));
    assert.ok(!deletedB.files.find(({ path }) => path === 'shared/new.pdf'));

    const secondSource = await createSharedPdfSource(rootId, root, journal);
    await Promise.all([
      source.change((mount) => writeFile(path.join(mount, 'shared', 'first-writer.pdf'), 'one')),
      secondSource.change((mount) => writeFile(path.join(mount, 'shared', 'second-writer.pdf'), 'two')),
    ]);
    const [concurrentA, concurrentB] = await reads();
    for (const account of [concurrentA, concurrentB]) {
      assert.ok(account.files.find(({ path }) => path === 'shared/first-writer.pdf'));
      assert.ok(account.files.find(({ path }) => path === 'shared/second-writer.pdf'));
    }

    await assert.rejects(source.change(async (mount) => {
      await writeFile(path.join(mount, 'shared', 'unfinished.pdf'), 'written before interruption');
      throw new Error('simulated interruption');
    }), /simulated interruption/);
    assert.ok(!(await library.read(b, 'same-key')).files.find(({ path }) => path === 'shared/unfinished.pdf'));
    await secondSource.refresh();
    assert.ok((await library.read(b, 'same-key')).files.find(({ path }) => path === 'shared/unfinished.pdf'));

    const changes = [{ path: 'shared/retried.pdf', revision: 'test-operation' }];
    await Promise.all([journal.record(rootId, 'one-operation', changes), journal.record(rootId, 'one-operation', changes)]);
    await assert.rejects(journal.record(rootId, 'one-operation', [{ ...changes[0], revision: null }]), /reused/);
    const observed = await pool.query('SELECT count(*)::int AS count FROM shared_folder_changes WHERE root_id = $1 AND path = $2',
      [rootId, changes[0].path]);
    assert.equal(observed.rows[0].count, 1);
    await Promise.all([library.read(b, 'same-key'), library.read(b, 'same-key')]);

    grants.set(a, { prefix: 'shared', writable: true });
    assert.ok(!(await library.read(a, 'same-key')).files.find(({ path }) => path === 'exclusive/a-only.pdf'));
    await assert.rejects(library.setLabel(a, 'exclusive/a-only.pdf', 'stale permission'), SharedSourceForbiddenError);
  } finally {
    try {
      if (scopes) await scopes.close();
      if (journalPool) await journalPool.end();
      if (pg) await pg.close();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
});