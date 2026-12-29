import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startPostgresFixture } from './pg-fixture.mjs';
import { createMaintenance, prepareAccounts } from '../../dist/server/runtime/maintenance.js';
import { schemaReceipt } from '../../dist/server/runtime/schemaCache.js';
import { createBookShareStore } from '../../dist/server/book-sharing/store.js';

test('deletion recovers across failed sharing and Drive cleanup and preserves unrelated data', async t => {
  const pg = await startPostgresFixture();
  let service, control;
  t.after(async () => {
    try {
      await service?.close();
      await control?.end();
    } finally {
      await pg.close();
    }
  });
  const root = await mkdtemp(path.join(tmpdir(), 'pdfit-deletion-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = path.join(root, 'data');
  const books = path.join(root, 'books');
  const shared = path.join(state, 'shared-pdfs');
  const password = path.join(root, 'pg-password');
  await mkdir(shared, { recursive: true });
  await mkdir(path.join(state, 'config'));
  await mkdir(books);
  await writeFile(password, pg.pool.options.password, { mode: 0o600 });
  // Use only this disposable cluster. Do not inherit any deployment paths.
  for (const name of Object.keys(process.env)) if (/^(PDFIT_|PG|BOOKS_)/i.test(name)) delete process.env[name];
  Object.assign(process.env, {
    PGHOST: pg.connection.host, PGPORT: String(pg.connection.port), PGDATABASE: pg.database,
    PDFIT_ACCOUNT_DATA: state, BOOKS_ROOT: books, PDFIT_POSTGRES_ADMIN_PASSWORD_FILE: password,
    PDFIT_FREE_DRIVE_BRIDGE_ORIGIN: 'https://bridge.example.test',
  });
  let bridgeDown = true;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://bridge.example.test');
    assert.equal(init.method, 'DELETE');
    calls.push(url.pathname);
    return new Response(null, { status: bridgeDown ? 503 : 204 });
  });
  service = await createMaintenance();
  await prepareAccounts(service);
  await service.bootstrapOwner('retire@example.test', 'fixture-password-123');
  control = pg.connectAdmin('pdfit_control');
  const { rows: [owner] } = await control.query('SELECT account_id, database_name FROM pdfit_account_databases');
  const id = owner.account_id;
  const registration = async () => (await control.query(
    'SELECT state FROM pdfit_account_databases WHERE account_id=$1', [id])).rows[0].state;
  const db = pg.connectAdmin(owner.database_name);
  for (const table of ['free_drive_accounts', 'free_drive_retired', 'free_drive_pairings']) {
    const fields = table === 'free_drive_accounts' ? 'grant_id,id,subject,email'
      : table === 'free_drive_pairings' ? 'id' : 'grant_id';
    const values = table === 'free_drive_accounts' ? "gen_random_uuid(),gen_random_uuid(),'sub','test@example.test'" : 'gen_random_uuid()';
    await db.query(`INSERT INTO ${table}(owner,request_secret,${fields}) VALUES ('browser',repeat('a',43),${values})`);
  }
  await db.end();
  const a = randomUUID(), b = randomUUID();
  for (const other of [a, b]) {
    await control.query(`INSERT INTO pdfit_auth_user (id,name,email,"emailVerified","createdAt","updatedAt")
      VALUES ($1,'test',$2,true,now(),now())`, [other, other + '@example.test']);
    await service.provisioner.provision(other);
  }
  const store = createBookShareStore(control);
  const send = (from, to, digit) => store.send(from, to,
    [{ digest: digit.repeat(64), size: 3, name: 'test.pdf' }], async () => {});
  const file = digit => path.join(shared, digit.repeat(64) + '.pdf');
  await send(id, a, 'a');
  await send(b, id, 'b');
  await send(b, a, 'b');
  await mkdir(file('a')); // unlink fails even when running as an administrator
  await writeFile(file('b'), 'pdf');
  const original = path.join(books, owner.database_name, 'original.pdf');
  const receipt = schemaReceipt(service.config.runtimeFile, id);
  await writeFile(original, 'original');
  await writeFile(receipt, 'receipt');
  await assert.rejects(service.deleteAccount(id), /identity removal/);
  await assert.rejects(service.provisioner.beginDeletion(id), /book-sharing/);
  assert.equal(await registration(), 'deleting');
  await assert.rejects(service.deleteAccount(id), /identity removal/);
  assert.equal((await control.query('SELECT * FROM pdfit_book_grants')).rowCount, 3);
  await assert.rejects(send(id, a, 'c'), /RECIPIENT_UNAVAILABLE/);
  await assert.rejects(send(b, id, 'c'), /RECIPIENT_UNAVAILABLE/);
  await rm(file('a'), { recursive: true });
  await writeFile(file('a'), 'pdf');
  await service.upgradeExisting();
  assert.equal(await registration(), 'deleting');
  assert.equal(calls.length, 3);
  assert.equal((await control.query('SELECT * FROM pdfit_auth_user WHERE id=$1', [id])).rowCount, 0);
  assert.equal((await control.query('SELECT * FROM pdfit_book_grants')).rowCount, 1);
  assert.equal((await control.query('SELECT * FROM pdfit_shared_objects')).rowCount, 1);
  assert.equal((await control.query('SELECT datallowconn FROM pg_database WHERE datname=$1', [owner.database_name])).rows[0].datallowconn, false);
  assert.deepEqual(await readdir(shared), [path.basename(file('b'))]);
  bridgeDown = false;
  await service.upgradeExisting();
  assert.equal(await registration(), 'deleted');
  assert.equal(calls.length, 6);
  assert.equal(new Set(calls).size, 3);
  assert.equal((await control.query('SELECT FROM pg_database WHERE datname=$1', [owner.database_name])).rowCount, 0);
  assert.equal((await control.query("SELECT FROM pdfit_account_databases WHERE state='ready'")).rowCount, 2);
  assert.equal(await readFile(original, 'utf8'), 'original');
  assert.equal(await readFile(file('b'), 'utf8'), 'pdf');
  await assert.rejects(readFile(receipt), { code: 'ENOENT' });
  for (const parent of [service.config.accountsRoot, path.join(books, '.pdfit-data')]) {
    assert.ok(!(await readdir(parent)).includes(owner.database_name));
  }
  await service.deleteAccount(id);
  assert.equal(calls.length, 6);
});
