import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { Pool } from 'pg';
import { createAccountDatabaseProvisioner, createAccountScopeRegistry } from '../../dist/server/accounts/index.js';

const exec = promisify(execFile);

test('legacy archive is restored once to the owner and deletion leaves the source untouched', async (t) => {
  assert.equal(process.env.PDFIT_LEGACY_MIGRATION_FIXTURE, 'disposable');
  const connection = { host: '127.0.0.1', port: 5432, user: 'postgres' };
  const control = new Pool({ ...connection, database: 'pdfit_account_db_fixture' });
  const source = new Pool({ ...connection, database: 'pdfit_legacy_source_fixture' });
  const fixtureRoot = await mkdtemp(path.join(tmpdir(), 'pdfit-legacy-fixture-'));
  const secret = 'fixture-local-account-secret-placeholder';
  const registry = createAccountScopeRegistry({
    control, connection, secret, assetsRoot: path.join(fixtureRoot, 'assets'), cacheRoot: path.join(fixtureRoot, 'cache'),
    maxActiveAccounts: 1,
  });
  t.after(async () => {
    await registry.close();
    await source.end();
    await control.end();
    assert.ok(path.basename(fixtureRoot).startsWith('pdfit-legacy-fixture-'));
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  await source.query(`CREATE EXTENSION vector;
  CREATE EXTENSION pgcrypto;
  CREATE TABLE legacy_books (
    id BIGSERIAL PRIMARY KEY,
    name text NOT NULL
  ); INSERT INTO legacy_books (name) VALUES ('A public-domain synthetic title');
  CREATE TABLE legacy_embeddings (embedding vector(2) NOT NULL);
  INSERT INTO legacy_embeddings VALUES ('[3,4]');`);
  const archivePath = path.join(fixtureRoot, 'books.dump');
  await exec('pg_dump', ['--host=127.0.0.1', '--username=postgres', '--no-password', '--format=custom',
    '--file=' + archivePath, 'pdfit_legacy_source_fixture']);
  const sha256 = createHash('sha256').update(await readFile(archivePath)).digest('hex');

  const provisioner = createAccountDatabaseProvisioner({
    admin: control, secret,
    protectedDatabases: ['pdfit_legacy_source_fixture'],
    connectAdmin: (database) => new Pool({ ...connection, database }),
    allowTenantSchemaCreate: true,
    allowTenantTempTables: true,
    async initializeAccount(pool, accountId) {
      assert.ok(accountId === 'fixture-owner' || accountId === 'fixture-new');
      await pool.query('CREATE TABLE IF NOT EXISTS account_bookmarks (path text PRIMARY KEY)');
    },
  });

  await provisioner.initialize();
  await assert.rejects(provisioner.provisionLegacy('fixture-owner', {
    archivePath, sha256, connection,
    async beforeActivate() { throw new Error('fixture interrupted after archive restore'); },
  }), /fixture interrupted/);
  assert.equal(await registry.isReady('fixture-owner'), false);
  await assert.rejects(provisioner.provision('fixture-owner'), /original legacy snapshot/);
  await provisioner.provisionLegacy('fixture-owner', { archivePath, sha256, connection });
  await provisioner.provisionLegacy('fixture-owner', { archivePath, sha256, connection });
  await assert.rejects(provisioner.provisionLegacy('fixture-other-owner', { archivePath, sha256, connection }), /reserved/);
  await provisioner.provision('fixture-new');
  assert.equal(await registry.getMount('fixture-new'), null);
  assert.deepEqual(await registry.listAccountsForMount(), [
    { accountId: 'fixture-owner', mountId: 'local-books', prefix: '', writable: true },
  ]);

  const owner = await registry.acquire('fixture-owner');
  await assert.rejects(registry.acquire('fixture-new'), { code: 'CAPACITY' });
  const ownedBooks = await owner.scope.pool.query('SELECT * FROM legacy_books');
  assert.deepEqual(ownedBooks.rows, [{ id: '1', name: 'A public-domain synthetic title' }]);
  const ownerEdit = await owner.scope.pool.query("INSERT INTO legacy_books (name) VALUES ('Owner edit') RETURNING id");
  assert.deepEqual(ownerEdit.rows, [{ id: '2' }]);
  const embeddings = await owner.scope.pool.query('SELECT embedding::text FROM legacy_embeddings');
  assert.deepEqual(embeddings.rows, [{ embedding: '[3,4]' }]);
  await owner.scope.pool.query('CREATE TABLE fixture_dynamic_embedding (id integer PRIMARY KEY)');
  await owner.scope.pool.query('CREATE TEMP TABLE fixture_page_edit (id integer) ON COMMIT DROP');
  owner.release();
  const newcomer = await registry.acquire('fixture-new');
  assert.notEqual(newcomer.scope.booksRoot, owner.scope.booksRoot);
  await assert.rejects(newcomer.scope.pool.query('SELECT * FROM legacy_books'), { code: '42P01' });
  newcomer.release();
  assert.equal(owner.scope.pool.ended, true);
  await provisioner.grantMount('fixture-new', { mountId: 'local-books', prefix: '', writable: false });
  assert.equal((await registry.getMount('fixture-new')).writable, false);

  await assert.rejects(provisioner.deleteAccount('fixture-owner'), /must be started/);
  await provisioner.beginDeletion('fixture-owner');
  assert.equal(await registry.isReady('fixture-owner'), false);
  assert.equal(await registry.getMount('fixture-owner'), null);
  await assert.rejects(provisioner.deleteAccount('fixture-owner', async () => {
    throw new Error('fixture interrupted during account asset cleanup');
  }), /fixture interrupted/);
  let assetsCleaned = false;
  await provisioner.deleteAccount('fixture-owner', async () => { assetsCleaned = true; });
  assert.equal(assetsCleaned, true);
  await provisioner.deleteAccount('fixture-owner', async () => { assert.fail('cleanup repeated after completion'); });
  await assert.rejects(provisioner.provision('fixture-owner'), /retired/);
  assert.equal(await registry.isReady('fixture-new'), true);
  const original = await source.query('SELECT * FROM legacy_books');
  assert.deepEqual(original.rows, [{ id: '1', name: 'A public-domain synthetic title' }]);
  const removed = await control.query('SELECT datname FROM pg_database WHERE datname = $1', [owner.scope.database]);
  assert.equal(removed.rowCount, 0);
});
