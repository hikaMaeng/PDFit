import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { root, normalizeVersion, stamp } from '../../../scripts/build-state.mjs';
import { signatures } from '../../../scripts/native-signature.mjs';
import { catalogKey, upgradeBatch, upgradeIfChanged } from '../dist/server/runtime/schemaCache.js';

function temporary(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'pdfit-reuse-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('a display version changes only the HTML marker and never hides dependency edits', () => {
  const html = '<meta name="pdfit-version" content="1.2.3"><script src="app-123.js"></script>';
  assert.equal(stamp(html, '1.2.4'), html.replace('1.2.3', '1.2.4'));
  assert.throws(() => stamp(html + html, '1.2.4'));
  assert.throws(() => stamp(html, 'bad'));
  const lock = (version, pg) => normalizeVersion('package-lock.json', JSON.stringify({
    version, packages: { '': { version }, 'apps/pdfit': { version }, 'packages/pdfit': { version }, 'node_modules/pg': { version: pg } },
  }));
  assert.equal(lock('1', '2'), lock('2', '2'));
  assert.notEqual(lock('1', '2'), lock('1', '3'));
});

test('a live swap requires matching server modules, runtime dependency specs and shared server assets', t => {
  const dir = temporary(t);
  const put = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  put('package.json', '{"version":"1"}');
  put('dist/server/index.js', 'one');
  put('dist/node_modules/@pdfit/pdfit/dist/server/image.png', 'a');
  const base = signatures(dir);
  put('dist/assets/app.js', 'two');
  put('dist/node_modules/@pdfit/pdfit/dist/front/viewer.js', 'new');
  put('package.json', '{"version":"2"}');
  assert.deepEqual(signatures(dir), base);
  put('dist/server/routes/new.js', 'two');
  assert.notEqual(signatures(dir).runtimeDigest, base.runtimeDigest);
  assert.equal(signatures(dir).schemaDigest, base.schemaDigest);
  put('dist/node_modules/@pdfit/pdfit/dist/server/image.png', 'b');
  assert.notEqual(signatures(dir).schemaDigest, base.schemaDigest);
  const prev = signatures(dir);
  put('package.json', '{"dependencies":{"pg":"8"}}');
  assert.notEqual(signatures(dir).runtimeDigest, prev.runtimeDigest);
});

test('failed migration invalidates earlier success even after a rollback', async t => {
  const file = path.join(temporary(t), 'schema');
  const apply = async () => {};
  const key = async () => 'A';
  assert.equal(await upgradeIfChanged(file, key, apply), true);
  assert.equal(await upgradeIfChanged(file, key, apply), false);
  await assert.rejects(upgradeIfChanged(file, async () => 'B', async () => { throw new Error('failed'); }));
  assert.equal(await upgradeIfChanged(file, key, apply), true);
});

test('account upgrades finish in-flight work on failure and start no further batches', async () => {
  const finished = [];
  await assert.rejects(upgradeBatch([1, 2, 3, 4], async n => {
    if (n === 2) throw new Error('broken');
    await delay(5);
    finished.push(n);
  }));
  assert.deepEqual(finished.sort(), [1, 3]);
});

const url = process.env.FREE_DRIVE_TEST_DATABASE_URL;
test('PostgreSQL catalog detects schema and grant drift while ignoring row changes', { skip: !url }, async t => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  t.after(async () => { await client.query('ROLLBACK'); await client.end(); });
  await client.query('BEGIN');
  await client.query('CREATE TABLE public.schema_cache_probe (id int PRIMARY KEY)');
  const key = () => catalogKey(client, ['A']);
  const first = await key();
  await client.query('INSERT INTO public.schema_cache_probe VALUES (1)');
  assert.equal(await key(), first);
  await client.query('ALTER TABLE public.schema_cache_probe ADD COLUMN name text');
  const changed = await key();
  assert.notEqual(changed, first);
  await client.query('GRANT SELECT ON public.schema_cache_probe TO PUBLIC');
  assert.notEqual(await key(), changed);
});

test('a version-only release refreshes both entries without invoking any compiler', async t => {
  const dir = temporary(t);
  function put(file, value) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), value);
  }
  mkdirSync(path.join(dir, 'scripts'));
  for (const name of ['build-workspace.mjs', 'build-state.mjs']) {
    copyFileSync(path.join(root, 'scripts', name), path.join(dir, 'scripts', name));
  }
  const state = await import(pathToFileURL(path.join(dir, 'scripts/build-state.mjs')).href);
  function release(version) {
    for (const file of ['package.json', 'apps/pdfit/package.json', 'apps/pdfit/docker/package.json', 'packages/pdfit/package.json']) {
      put(file, JSON.stringify({ version }));
    }
    put('package-lock.json', JSON.stringify({ version, packages: {
      '': { version }, 'apps/pdfit': { version }, 'packages/pdfit': { version },
    } }));
  }
  release('1.0.0');
  for (const workspace of state.workspaces) put(workspace + '/dist/compiled.js', 'immutable');
  for (const html of state.html) put('apps/pdfit/dist/' + html, '<meta name="pdfit-version" content="1.0.0">');
  put('apps/pdfit/dist/node_modules/@pdfit/pdfit/package.json', '{"version":"1.0.0"}');
  const input = state.buildKey();
  const output = state.outputKey();
  state.save(path.join(dir, '.turbo/workspace.json'), { input, output });
  release('1.0.1');
  const log = execFileSync(process.execPath, ['scripts/build-workspace.mjs'], { cwd: dir, encoding: 'utf8' });
  assert.match(log, /reused verified/);
  for (const html of state.html) assert.match(readFileSync(path.join(state.app, html), 'utf8'), /1\.0\.1/);
  assert.equal(state.outputKey(), output);
  put('packages/pdfit/dist/compiled.js', 'changed');
  assert.notEqual(state.outputKey(), output);
  put('apps/pdfit/src/front/new.ts', 'changed');
  assert.notEqual(state.buildKey(), input);
});
