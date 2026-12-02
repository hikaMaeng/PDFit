
import assert from 'node:assert/strict';
import test from 'node:test';
import { startFreeDriveFixture } from './free-drive-fixture.mjs';

const database = process.env.FREE_DRIVE_TEST_DATABASE_URL;

test('Free mounts several folders and accounts with browser isolation and ranged downloads', { skip: !database }, async (t) => {
  const fixture = await startFreeDriveFixture(database);
  t.after(() => fixture.close());
  const url = 'http://127.0.0.1:' + fixture.port + '/api/drive';
  let cookie;
  const call = (path, options = {}, browserCookie = cookie) => fetch(url + path, {
    ...options, headers: { ...(browserCookie ? { Cookie: browserCookie } : {}), ...options.headers },
  });
  async function connect(account) {
    const start = await call('/pairings', { method: 'POST' });
    assert.equal(start.status, 201);
    cookie ??= start.headers.get('set-cookie').split(';')[0];
    const { id } = await start.json();
    const suffix = '/pairings/' + id + '/claim';
    assert.equal((await call(suffix, { method: 'POST' })).status, 202);
    assert.equal((await call(suffix, { method: 'POST' }, '')).status, 404);
    fixture.approve(id, account);
    assert.equal((await call(suffix, { method: 'POST' })).status, 204);
    const { accounts } = await (await call('')).json();
    return accounts.find(({ email }) => email === (account === 0 ? 'first@example.test' : 'second@example.test'));
  }
  const attach = (accountId, folder) => call('/mounts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId, folder }),
  });
  const first = await connect(0);
  assert.equal((await attach(first.id, 'https://drive.google.com/drive/u/0/folders/one?resourcekey=resource-key')).status, 204);
  assert.equal((await attach(first.id, 'two')).status, 204);
  assert.equal((await attach(first.id, 'one')).status, 204);
  const second = await connect(1);
  assert.equal((await attach(second.id, 'other')).status, 204);
  const state = await (await call('')).json();
  assert.equal(state.accounts.length, 2);
  assert.equal(state.mounts.length, 3);
  assert.equal(state.mounts.filter((mount) => mount.name === 'Shared name').length, 2);
  assert.deepEqual((await (await call('', {}, '')).json()).mounts, []);
  assert.equal((await call('', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await attach(second.id, 'https://unexpected.test/drive/folders/other')).status, 400);

  assert.equal((await connect(0)).id, first.id, 'reconnecting keeps mounts');
  const mount = state.mounts.find(({ accountId, name }) => accountId === first.id && name === 'Shared name');
  const prefix = '/mounts/' + mount.id;
  assert.equal((await call(prefix + '/folders', {}, '')).status, 404);
  assert.deepEqual((await (await call(prefix + '/folders')).json()).entries.map(({ name }) => name), ['Nested']);
  const nested = prefix + '/folders?folder=deep';
  assert.deepEqual((await (await call(nested)).json()).entries.map(({ name }) => name), ['Example.pdf']);
  fixture.addNestedPdf();
  assert.deepEqual((await (await call(nested)).json()).entries.map(({ name }) => name), ['Example.pdf', 'Newly added.pdf']);
  assert.equal((await call(prefix + '/pdf/private')).status, 404);
  assert.equal((await call(prefix + '/pdf/pdfOne', { method: 'HEAD' })).headers.get('content-length'), String(fixture.bytes.length));
  const reply = await call(prefix + '/pdf/pdfOne', { headers: { Range: 'bytes=0-4' } });
  assert.equal(reply.status, 206);
  assert.equal(reply.headers.get('content-range'), 'bytes 0-4/' + fixture.bytes.length);
  assert.equal(await reply.text(), '%PDF-');
  assert.equal((await call(prefix + '/pdf/pdfOne', { headers: { Range: 'bytes=99999-' } })).status, 416);

  assert.equal((await call(prefix, { method: 'DELETE' })).status, 204);
  assert.equal((await call(prefix + '/folders')).status, 404);
  assert.equal((await call('/accounts/' + second.id, { method: 'DELETE' })).status, 204);
  assert.deepEqual((await (await call('')).json()).mounts.map(({ name }) => name), ['Second folder']);
});
