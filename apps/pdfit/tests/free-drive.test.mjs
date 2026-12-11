
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { startFreeDriveFixture } from './free-drive-fixture.mjs';
import { parseDriveState } from '@pdfit/pdfit/common/protocol/free-drive';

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
  fixture.providerCalls.length = 0;
  const state = parseDriveState(await (await call('')).json());
  assert.deepEqual(fixture.providerCalls, [], 'sidebar reads only the saved catalog');
  assert.equal(state.accounts.length, 2);
  assert.equal(state.mounts.length, 3);
  assert.equal(state.mounts.filter((mount) => mount.name === 'Shared name').length, 2);
  assert.deepEqual((await (await call('', {}, '')).json()).mounts, []);
  assert.equal((await call('', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await attach(second.id, 'https://unexpected.test/drive/folders/other')).status, 400);

  assert.equal((await connect(0)).id, first.id, 'reconnecting keeps mounts');
  const mount = state.mounts.find(({ accountId, name }) => accountId === first.id && name === 'Shared name');
  assert.equal(mount.rootFolderId, 'one');
  assert.deepEqual(mount.folders, [
    { id: 'empty', name: 'Empty', children: [] },
    { id: 'deep', name: 'Nested', children: [{ id: 'level2', name: 'Level two' }] },
  ]);
  assert.deepEqual(state.mounts.find(({ accountId }) => accountId === second.id).folders, []);
  const prefix = '/mounts/' + mount.id;
  assert.equal((await call(prefix + '/folders', {}, '')).status, 404);
  const nested = prefix + '/folders?folder=deep';
  const listings = () => fixture.providerCalls.filter(([kind]) => kind === 'list').map(([, parent]) => parent);
  const names = async (path, options) => (await (await call(path, options)).json()).entries.map(({ name }) => name);
  fixture.providerCalls.length = 0;
  assert.deepEqual(await names(prefix + '/folders'), ['Empty', 'Nested']);
  assert.deepEqual(await names(nested), ['Level two', 'Example.pdf']);
  assert.deepEqual(await names(prefix + '/folders?folder=level2'), ['Level three']);
  fixture.addNestedPdf();
  fixture.addNestedFolder();
  assert.deepEqual(await names(nested), ['Level two', 'Example.pdf']);
  assert.deepEqual(fixture.providerCalls, [], 'indexed navigation does not use Google or the bridge');

  fixture.setIncompleteFolder('deep');
  assert.equal((await call(nested, { method: 'POST' })).status, 502);
  assert.deepEqual(await names(nested), ['Level two', 'Example.pdf'], 'an incomplete sync preserves the previous snapshot');
  fixture.setIncompleteFolder(null);
  fixture.providerCalls.length = 0;
  const synced = await (await call(nested, { method: 'POST' })).json();
  assert.equal(synced.catalogChanged, true);
  assert.deepEqual(synced.entries.map(({ name }) => name), ['Level two', 'New nested folder', 'Example.pdf', 'Newly added.pdf']);
  assert.deepEqual(listings(), ['deep', 'deep', 'level2', 'newNested', 'level3'], 'manual sync paginates only the selected subtree');
  const { mounts: refreshed } = await (await call('')).json();
  assert.deepEqual(refreshed.find(({ id }) => id === mount.id).folders[1].children.map(({ id }) => id), ['level2', 'newNested']);

  fixture.addFolder();
  fixture.providerCalls.length = 0;
  assert.deepEqual(await names(prefix + '/folders'), ['Empty', 'Nested']);
  assert.deepEqual(await names(prefix + '/folders?folder=newFolder'), ['New child.pdf']);
  assert.deepEqual(listings(), ['newFolder'], 'an index miss reads only the requested folder');
  assert.deepEqual(await names(prefix + '/folders'), ['Empty', 'Nested', 'New folder']);
  fixture.providerCalls.length = 0;
  assert.deepEqual(await names(prefix + '/folders?folder=empty'), []);
  assert.deepEqual(fixture.providerCalls, [], 'a known empty folder is an index hit');

  assert.equal((await call(prefix + '/pdf/private')).status, 404);
  assert.equal((await call(prefix + '/pdf/pdfOne', { method: 'HEAD' })).headers.get('content-length'), String(fixture.bytes.length));
  const reply = await call(prefix + '/pdf/pdfOne', { headers: { Range: 'bytes=0-4' } });
  assert.equal(reply.status, 206);
  assert.equal(reply.headers.get('content-range'), 'bytes 0-4/' + fixture.bytes.length);
  assert.equal(await reply.text(), '%PDF-');
  assert.equal((await call(prefix + '/pdf/pdfOne', { headers: { Range: 'bytes=99999-' } })).status, 416);
  const download = await call(prefix + '/pdf/pdfOne?download=1');
  assert.match(download.headers.get('content-disposition'), /^attachment; filename="Example\.pdf"$/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), fixture.bytes);
  fixture.movePdfOutside();
  fixture.providerCalls.length = 0;
  assert.equal((await call(prefix + '/pdf/pdfOne')).status, 404);
  assert.deepEqual(await names(nested), ['Level two', 'New nested folder', 'Newly added.pdf']);
  assert.deepEqual(fixture.providerCalls, [['metadata', 'pdfOne'], ['metadata', 'two']]);
  fixture.removeOnDownload('added');
  fixture.providerCalls.length = 0;
  assert.equal((await call(prefix + '/pdf/added')).status, 404);
  assert.deepEqual(await names(nested), ['Level two', 'New nested folder']);
  assert.deepEqual(listings(), [], 'an anomalous file response does not trigger a folder scan');
  assert.deepEqual(fixture.providerCalls.filter(([, target]) => target === 'added'),
    [['metadata', 'added'], ['media', 'added'], ['metadata', 'added']]);

  const legacySecret = randomBytes(32).toString('base64url');
  const legacyMount = '/mounts/' + await fixture.seedLegacyMount(legacySecret) + '/folders';
  fixture.providerCalls.length = 0;
  const legacyCookie = 'pdfit_drive_browser=' + legacySecret;
  assert.deepEqual((await (await call('', {}, legacyCookie)).json()).mounts[0].folders, []);
  assert.deepEqual(fixture.providerCalls, [], 'a sidebar read does not start a legacy import');
  const firstLegacy = await Promise.all([call(legacyMount, {}, legacyCookie), call(legacyMount + '?folder=deep', {}, legacyCookie)]);
  assert.deepEqual(firstLegacy.map((response) => response.status), [200, 200]);
  assert.ok((await Promise.all(firstLegacy.map((response) => response.json()))).some((page) => page.catalogChanged));
  assert.deepEqual(listings(), ['one', 'one', 'deep', 'deep', 'empty', 'newFolder', 'level2', 'newNested', 'level3'],
    'concurrent first opens share one complete import');
  fixture.providerCalls.length = 0;
  const { mounts: imported } = await (await call('', {}, legacyCookie)).json();
  assert.deepEqual(imported[0].folders.map(({ id }) => id), ['empty', 'deep', 'newFolder']);
  assert.equal((await call(legacyMount + '?folder=deep', {}, legacyCookie)).status, 200);
  assert.deepEqual(fixture.providerCalls, []);

  assert.equal((await call(prefix, { method: 'DELETE' })).status, 204);
  assert.equal((await call(prefix + '/folders')).status, 404);
  assert.equal((await call('/accounts/' + second.id, { method: 'DELETE' })).status, 204);
  assert.deepEqual((await (await call('')).json()).mounts.map(({ name }) => name), ['Second folder']);
});
