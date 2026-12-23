import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { databaseIdentity } from '../../dist/server/accounts/identity.js';
import { ensureBookRootLayout } from '../../dist/server/runtime/bookRootLayout.js';
import { acceptsMaintenanceToken, maintenanceToken } from '../../dist/server/runtime/maintenanceClient.js';

test('native maintenance requires the installation token', () => {
  const secret = 'a'.repeat(64);
  assert.ok(acceptsMaintenanceToken(secret, maintenanceToken(secret)));
  assert.equal(acceptsMaintenanceToken(secret, maintenanceToken('b'.repeat(64))), false);
  assert.equal(acceptsMaintenanceToken(secret, undefined), false);
  assert.equal(acceptsMaintenanceToken(secret, 'a'), false);
});

test('relocation requires both installation markers and existing account storage', async t => {
  const prefix = 'pdfit-native-relocation-';
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(async () => {
    assert.ok(path.basename(directory).startsWith(prefix));
    await rm(directory, { recursive: true, force: true });
  });
  const root = await realpath(directory);
  const booksRoot = path.join(root, 'books');
  const generatedRoot = path.join(root, 'generated');
  const previous = '/app/data/books/이북';
  const secret = 'a'.repeat(64);
  const token = createHmac('sha256', secret).update('pdfit book root layout v1').digest('hex');
  const accountId = '11111111-2222-4333-8444-555555555555';
  const { database } = databaseIdentity(accountId, secret);
  await mkdir(path.join(booksRoot, '.pdfit-data'), { recursive: true });
  await mkdir(path.join(booksRoot, database));
  await mkdir(path.join(generatedRoot, database, 'assets'), { recursive: true });
  await writeFile(path.join(generatedRoot, 'installation'), token);
  const marker = path.join(booksRoot, '.pdfit-data', 'installation');
  await writeFile(marker, 'invalid');

  let registeredRoot = previous;
  const control = { connect: async () => ({ release() {}, async query(sql, parameters) {
    if (sql.startsWith('SELECT root FROM')) return { rows: [{ root: registeredRoot }] };
    if (sql.includes('SELECT account_id,database_name,state')) {
      return { rows: [{ account_id: accountId, database_name: database, state: 'ready' }] };
    }
    if (sql.includes('SELECT m.account_id')) return { rows: [] };
    if (sql.startsWith('UPDATE pdfit_book_root_layout')) {
      assert.equal(parameters[1], registeredRoot);
      registeredRoot = parameters[0];
      return { rowCount: 1 };
    }
    return { rows: [] };
  } }) };
  const accountPool = () => ({ query: async () => ({ rows: [{ name: null }] }), end: async () => {} });
  const config = { booksRoot, generatedRoot, accountsRoot: root, state: root };
  const relocate = () => ensureBookRootLayout(control, config, secret, accountPool,
    () => { throw new Error('Relocation must never create account storage.'); }, previous);

  await assert.rejects(relocate(), /same installation/);
  assert.equal(registeredRoot, previous);
  await writeFile(marker, token);
  await assert.rejects(relocate(), /ENOENT/);
  assert.equal(registeredRoot, previous);
  await mkdir(path.join(generatedRoot, database, 'cache'));
  await relocate();
  assert.equal(registeredRoot, booksRoot);
});
