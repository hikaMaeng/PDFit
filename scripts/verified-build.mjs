import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { app, buildKey, digest, html, outputKey, readJson, receipt, root, save, stamp, testKey, tree } from './build-state.mjs';
import { signatures } from './native-signature.mjs';

const dir = path.join(root, '.turbo');
const record = path.join(dir, 'verified-build.json');
const cache = path.join(dir, 'verified-dist.tar');
const shared = 'node_modules/@pdfit/pdfit/package.json';
const overlay = [...html, shared];
const tar = (...args) => execFileSync('tar', args, { cwd: root, windowsHide: true });
const hash = file => digest(readFileSync(file));
const fail = why => { throw new Error('DEV_REQUIRED: ' + why + '. Run node scripts/dev-finish.mjs during development.'); };

export function inputs() {
  const version = readJson(path.join(root, 'package.json')).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail('invalid version');
  const contract = readJson(path.join(root, 'release-contracts/pdfit/v' + version + '.json'));
  if (contract.pdfitVersion !== version) fail('invalid release contract');
  delete contract.pdfitVersion;
  return { build: buildKey(), tests: testKey(), contract: digest(JSON.stringify(contract)) };
}

export function validate(record, keys, actualHash) {
  if (!record?.data || digest(JSON.stringify(record.data)) !== record.checksum) fail('missing or damaged build receipt');
  const data = record.data;
  if (data.format !== 1 || !data.output || !data.image) fail('incomplete test evidence');
  for (const key of ['build', 'tests', 'contract']) {
    if (data[key] !== keys[key]) fail(key + ' inputs changed');
  }
  if (data.archive !== actualHash()) fail('build cache changed');
  return data;
}

// Store only tested local output. No deployment revision, GF candidate or connection.
export function cacheBuild(before) {
  const output = outputKey();
  const passed = receipt(path.join(dir, 'release-tests.json'))?.passed;
  const workspace = receipt(path.join(dir, 'workspace.json'));
  if (!output || workspace?.input !== before.build || workspace.output !== output ||
      !passed?.startsWith([before.build, output, before.tests, 'sha256:'].join('/'))) fail('tests do not cover this build');
  const temp = mkdtempSync(path.join(dir, 'verify-'));
  try {
    const archive = path.join(temp, 'dist.tar');
    const templates = Object.fromEntries(overlay.map(file => [file, readFileSync(path.join(app, file), 'utf8')]));
    tar('-cf', archive, ...overlay.flatMap(file => ['--exclude', 'dist/' + file]), '-C', path.dirname(app), 'dist');
    tar('-xf', archive, '-C', temp);
    for (const [file, text] of Object.entries(templates)) {
      writeFileSync(path.join(temp, 'dist', file), text, { flag: 'wx' });
    }
    if (tree(temp, ['dist']) !== tree(path.dirname(app), ['dist'])) fail('dist round trip differs');
    copyFileSync(path.join(root, 'apps/pdfit/docker/package.json'), path.join(temp, 'package.json'));
    const data = { format: 1, ...before, output, image: passed.split('/').at(-1), templates,
      signatures: signatures(temp), archive: hash(archive) };
    if (outputKey() !== output || receipt(path.join(dir, 'release-tests.json'))?.passed !== passed) fail('results changed during verification');
    const result = { data, checksum: digest(JSON.stringify(data)) };
    validate(result, inputs(), () => data.archive);
    renameSync(archive, cache);
    save(record, result);
  } finally {
    rmSync(temp, { recursive: true });
  }
}

export function verifiedBuild() {
  return validate(receipt(record), inputs(), () => {
    try { return hash(cache); } catch { return null; }
  });
}

// Reuse a private copy, then check it again before writing the version overlay.
// No mutable workspace dist or installed packages enter the archive.
export function packBuild(target, revision, version, data, source = cache, base = root) {
  if (!/^[0-9a-f]{40}$/.test(revision) || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid revision or version');
  mkdirSync(target);
  const archive = path.join(target, 'dist.tar');
  copyFileSync(source, archive);
  if (hash(archive) !== data.archive) fail('cache changed while copying');
  for (const name of overlay) {
    const file = path.join(target, 'dist', name);
    mkdirSync(path.dirname(file), { recursive: true });
    const text = data.templates[name];
    writeFileSync(file, name === shared ? JSON.stringify({ ...JSON.parse(text), version }, null, 2) + '\n' : stamp(text, version));
  }
  const manifest = readJson(path.join(base, 'apps/pdfit/docker/package.json'));
  if (manifest.version !== version) fail('runtime version mismatch');
  writeFileSync(path.join(target, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  copyFileSync(path.join(base, 'scripts/native-signature.mjs'), path.join(target, 'native-signature.mjs'));
  writeFileSync(path.join(target, 'release.json'), JSON.stringify({ version, revision, dirty: false, ...data.signatures }, null, 2));
  tar('-rf', archive, '-C', target, ...overlay.map(name => 'dist/' + name), 'package.json', 'native-signature.mjs', 'release.json');
  writeFileSync(path.join(target, '../native.tar.gz'), gzipSync(readFileSync(archive), { level: 1 }), { flag: 'wx' });
  rmSync(archive);
}
