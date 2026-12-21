import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Pool } from 'pg';
import {
  createAccountDatabaseProvisioner,
  createAccountScopeRegistry,
} from '../dist/server/accounts/index.js';

const fixture = process.env.PDFIT_ACCOUNT_PG_FIXTURE;
if (!fixture) throw new Error('PDFIT_ACCOUNT_PG_FIXTURE must point at a disposable empty PostgreSQL cluster');

test('real PostgreSQL account databases and cache roots are isolated', async (t) => {
  const url = new URL(fixture);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/pdfit_account_db_fixture');
  const admin = new Pool({ connectionString: url.toString() });
  const accountAId = 'account_A_' + randomUUID();
  const accountBId = 'account_B_' + randomUUID();
  const controlRole = 'pdfit_account_fixture_reader';
  const controlUrl = new URL(url);
  controlUrl.username = controlRole;
  controlUrl.password = 'test-only-account-fixture-reader-secret';
  const control = new Pool({ connectionString: controlUrl.toString() });
  const directory = await mkdtemp(path.join(tmpdir(), 'pdfit-account-scope-'));
  const secret = 'test-only-account-namespace-secret-key';
  const registry = createAccountScopeRegistry({
    control, secret,
    connection: { host: url.hostname, port: Number(url.port) },
    accountsRoot: path.join(directory, 'accounts'),
    maxActiveAccounts: 2,
  });
  t.after(async () => {
    await registry.close();
    await control.end();
    await admin.end();
    await rm(directory, { recursive: true, force: true });
  });

  let failPreparation = true;
  const provisioner = createAccountDatabaseProvisioner({
    admin, secret, controlRole,
    connectAdmin(database) {
      const target = new URL(url);
      target.pathname = '/' + database;
      return new Pool({ connectionString: target.toString() });
    },
    async initializeAccount(pool) {
      if (failPreparation) {
        failPreparation = false;
        throw new Error('test interruption after database creation');
      }
      await pool.query('CREATE TABLE IF NOT EXISTS account_books (path TEXT PRIMARY KEY, title TEXT NOT NULL)');
    },
  });

  await admin.query(`DO $role$ BEGIN
    CREATE ROLE pdfit_account_fixture_reader LOGIN PASSWORD 'test-only-account-fixture-reader-secret';
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $role$`);
  await provisioner.initialize();
  await assert.rejects(provisioner.provision(accountAId), /test interruption/);
  await assert.rejects(registry.get(accountAId), { code: 'NOT_READY' });
  await Promise.all([
    provisioner.provision(accountAId),
    provisioner.provision(accountAId),
    provisioner.provision(accountBId),
  ]);

  const [accountA, accountB] = await Promise.all([registry.get(accountAId), registry.get(accountBId)]);
  assert.notEqual(accountA.database, accountB.database);
  assert.notEqual(accountA.role, accountB.role);
  assert.equal(await registry.get(accountAId), accountA);
  assert.notEqual(accountA.accountRoot, accountB.accountRoot);
  assert.notEqual(accountA.booksRoot, accountB.booksRoot);
  assert.notEqual(accountA.cacheRoot, accountB.cacheRoot);
  assert.notEqual(accountA.assetsRoot, accountB.assetsRoot);

  for (const scope of [accountA, accountB]) {
    const title = 'title-' + scope.accountId;
    const documentPath = 'shared/same.pdf';
    await scope.pool.query('INSERT INTO account_books VALUES ($1, $2)', [documentPath, title]);
    await writeFile(path.join(scope.cacheRoot, 'same.cache'), title);
    await writeFile(path.join(scope.assetsRoot, 'cover.png'), title);
    await assert.rejects(scope.pool.query('CREATE TABLE public.forbidden (id INT)'), { code: '42501' });
  }

  for (const scope of [accountA, accountB]) {
    const expected = 'title-' + scope.accountId;
    const rows = await scope.pool.query('SELECT title FROM account_books WHERE path = $1', ['shared/same.pdf']);
    assert.deepEqual(rows.rows, [{ title: expected }]);
    assert.equal(await readFile(path.join(scope.cacheRoot, 'same.cache'), 'utf8'), expected);
    assert.equal(await readFile(path.join(scope.assetsRoot, 'cover.png'), 'utf8'), expected);
  }

  for (const [scope, forbiddenDb] of [
    [accountA, accountB.database], [accountB, accountA.database], [accountA, url.pathname.slice(1)],
  ]) {
    const cross = new Pool({ ...scope.pool.options, password: scope.pool.options.password, database: forbiddenDb });
    try {
      await assert.rejects(cross.query('SELECT current_database()'), { code: '42501' });
    } finally {
      await cross.end();
    }
  }

  await assert.rejects(registry.get('../account_B'), /Invalid account identity/);
  await assert.rejects(registry.get('no_account'), { code: 'NOT_READY' });
  await admin.query("UPDATE pdfit_account_databases SET state = 'preparing' WHERE account_id = $1", [accountAId]);
  await assert.rejects(registry.get(accountAId), { code: 'NOT_READY' });
});
