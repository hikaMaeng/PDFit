import assert from 'node:assert/strict';
import test from 'node:test';
import { accountDeletion } from '../dist/server/accounts/deletion.js';
import { clearDeletedAccountData } from '../src/front/auth/cache.ts';
import { revokeFreeDriveGrants } from '@pdfit/pdfit/server';

test('cleanup reports each participant and retries without disclosing identity or errors', async () => {
  const reports = [];
  const cleanup = accountDeletion(item => reports.push(item));
  const accountId = 'private-identifier';
  let attempt = 0;
  cleanup.register('first', async () => {
    if (!attempt++) throw new Error('secret detail');
    return { removed: 1 };
  });
  cleanup.register('other', async context => {
    assert.equal(context.accountId, accountId);
    return { removed: 0 };
  });
  assert.throws(() => cleanup.register('first', async () => ({})), /duplicate/);
  await assert.rejects(cleanup.run({ accountId }), /incomplete: first/);
  assert.throws(() => cleanup.register('late', async () => ({})));
  await cleanup.run({ accountId });
  assert.deepEqual(reports.map(item => item.status), ['failed', 'done', 'done', 'done']);
  assert.equal(reports[2].counts.removed, 1);
  assert.doesNotMatch(JSON.stringify(reports), /private-identifier|secret detail/);
});

test('Drive disconnect requires an acknowledgement for each grant and never follows redirects', async () => {
  const origin = 'https://bridge.example.test';
  const rows = Array.from({ length: 6 }, () => ({ grant_id: crypto.randomUUID(), request_secret: 'x'.repeat(43) }));
  const tenant = { query: async () => ({ rows }) };
  const sent = [];
  let fail = true;
  const send = async (url, init) => {
    sent.push([url.origin, url.pathname, init.method, init.redirect, init.headers.Authorization]);
    return new Response(null, { status: fail && url.pathname.endsWith(rows[0].grant_id) ? 503 : 204 });
  };
  await assert.rejects(revokeFreeDriveGrants(tenant, 'http://bridge.example.test', send));
  await assert.rejects(revokeFreeDriveGrants(tenant, origin, send), /incomplete/);
  assert.deepEqual(sent, rows.map(row => [origin, '/api/free-drive/grants/' + row.grant_id, 'DELETE', 'error', 'Bearer ' + row.request_secret]));
  fail = false;
  assert.deepEqual(await revokeFreeDriveGrants(tenant, origin, send), { grants: 6 });
});

test('deletion clears browser preferences, validators and thumbnails only for the deleted account', async t => {
  const other = ['pdfit.language', 'pdfit.language.account.ab', 'pdfit.read.v1.ab', 'other.account.a'];
  const keys = () => [...other, 'pdfit.language.account.a', 'pdfit.read.v1.a', 'pdfit.read.v2.a', 'pdfit-cover-thumbnails-v1.account.a'];
  const storage = () => {
    const data = keys();
    return { data, get length() { return data.length; }, key: i => data[i], removeItem: key => data.splice(data.indexOf(key), 1) };
  };
  const localStorage = storage(), sessionStorage = storage(), cache = storage();
  globalThis.window = { localStorage, sessionStorage, caches: { keys, delete: async key => cache.removeItem(key) } };
  t.after(() => { delete globalThis.window; });
  await clearDeletedAccountData('a');
  for (const tier of [localStorage, sessionStorage, cache]) assert.deepEqual(tier.data, other);
});
