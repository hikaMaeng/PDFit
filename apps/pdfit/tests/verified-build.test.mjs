import { withDevLock } from '../../../scripts/dev-lock.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { digest, readJson } from '../../../scripts/build-state.mjs';
import { packBuild, validate } from '../../../scripts/verified-build.mjs';

test('verified build refuses stale, damaged and partial results before packaging', () => {
  const keys = { build: 'a', tests: 'b', contract: 'c' };
  const data = { ...keys, format: 1, image: 'pg', output: 'dist', archive: 'cache' };
  const record = { data, checksum: digest(JSON.stringify(data)) };
  const check = (r, k = keys, hash = 'cache') => validate(r, k, () => hash);
  assert.equal(check(record), data);
  for (const key of Object.keys(keys)) assert.throws(() => check(record, { ...keys, [key]: 'stale' }), /DEV_REQUIRED/);
  assert.throws(() => check(null), /DEV_REQUIRED/);
  assert.throws(() => check({ ...record, checksum: '' }), /DEV_REQUIRED/);
  assert.throws(() => check(record, keys, 'wrong'), /DEV_REQUIRED/);
  const partial = { ...data, image: '' };
  assert.throws(() => check({ data: partial, checksum: digest(JSON.stringify(partial)) }), /incomplete/);
});

test('version-only overlay keeps tested bytes, stamps both pages and rejects a changed cache', t => {
  const base = mkdtempSync(path.join(tmpdir(), 'pdfit-build-'));
  t.after(() => rmSync(base, { recursive: true }));
  for (const dir of ['apps/pdfit/docker', 'scripts', 'dist', 'out']) mkdirSync(path.join(base, dir), { recursive: true });
  const version = '0.9.10';
  const revision = '1'.repeat(40);
  const shared = 'node_modules/@pdfit/pdfit/package.json';
  const page = '<meta name="pdfit-version" content="0.9.9">';
  const cache = path.join(base, 'cache.tar');
  writeFileSync(path.join(base, 'apps/pdfit/docker/package.json'), JSON.stringify({ version }));
  writeFileSync(path.join(base, 'scripts/native-signature.mjs'), 'export {};');
  writeFileSync(path.join(base, 'dist/file'), 'tested');
  execFileSync('tar', ['-cf', cache, '-C', base, 'dist']);
  writeFileSync(path.join(base, 'dist/file'), 'changed');
  const data = { archive: digest(readFileSync(cache)), templates: {
    'index.html': page, 'viewer/index.html': page, [shared]: '{"version":"0.9.9"}',
  } };
  packBuild(path.join(base, 'native'), revision, version, data, cache, base);
  const out = path.join(base, 'out');
  execFileSync('tar', ['-xzf', path.join(base, 'native.tar.gz'), '-C', out]);
  assert.equal(readJson(path.join(out, 'release.json')).revision, revision);
  assert.equal(readJson(path.join(out, 'dist', shared)).version, version);
  for (const file of ['index.html', 'viewer/index.html']) {
    assert.equal(readFileSync(path.join(out, 'dist', file), 'utf8'), page.replace('0.9.9', version));
  }
  assert.equal(readFileSync(path.join(out, 'dist/file'), 'utf8'), 'tested');
  writeFileSync(cache, 'changed');
  assert.throws(() => packBuild(path.join(base, 'bad'), revision, version, data, cache, base), /DEV_REQUIRED/);
});

test('development completion serializes writers and releases the lock on failure', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pdfit-lock-'));
  t.after(() => rmSync(dir, { recursive: true }));
  assert.throws(() => withDevLock(dir, waited => {
    assert.equal(waited, false);
    assert.throws(() => withDevLock(dir, () => assert.fail('unexpected second writer'), 0), /DEV_BUSY/);
    throw new Error('interrupted');
  }), /interrupted/);
  assert.equal(withDevLock(dir, waited => waited), false);
});
