import { execSync } from 'node:child_process';
import path from 'node:path';
import { dependencyKey, digest, normalizeVersion, readJson, receipt, root, save, tree } from './build-state.mjs';

const file = path.join(root, '.turbo/installed.json');
const lock = 'node_modules/.package-lock.json';
const npm = command => execSync('npm ' + command, { cwd: root, encoding: 'utf8', windowsHide: true });
const input = digest(dependencyKey() + npm('--version').trim());
function inventory() {
  const { packages } = readJson(path.join(root, lock));
  const files = Object.keys(packages).filter(dir => dir.includes('node_modules/')).map(dir => dir + '/package.json');
  return tree(root, [lock, ...files], (name, data) => {
    const link = packages[path.posix.dirname(name)];
    return link?.link ? normalizeVersion(link.resolved + '/package.json', data) : data;
  });
}
const prior = receipt(file);
function staleReason() {
  if (process.argv.includes('--force')) return 'forced';
  if (!prior) return 'missing installation receipt';
  if (prior.input !== input) return 'dependency inputs or toolchain changed';
  try {
    if (prior.inventory !== inventory()) return 'installed package inventory changed';
  } catch { return 'unreadable installed package inventory'; }
  try { npm('ls --all --offline --silent'); }
  catch { return 'npm ls failed'; }
  return null;
}
const reason = staleReason();
if (!reason) {
  console.log('[deps] verified installed workspace dependencies');
} else {
  console.log('[deps] reinstalling during development: ' + reason);
  save(file, null);
  save(path.join(root, '.turbo/workspace.json'), null);
  save(path.join(root, '.turbo/release-tests.json'), null);
  execSync('npm ci --no-audit --no-fund --prefer-offline', { cwd: root, stdio: 'inherit' });
  save(file, { input, inventory: inventory() });
}
