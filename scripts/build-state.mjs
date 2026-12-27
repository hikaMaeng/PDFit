import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const root = path.resolve(import.meta.dirname, '..');
export const workspaces = ['packages/pdfit', 'packages/pdfit-bot2', 'packages/pdfit-librarian', 'apps/pdfit'];
export const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
export function receipt(file) {
  try { return readJson(file); } catch { return null; }
}
export function save(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.' + process.pid + '.tmp';
  writeFileSync(temporary, JSON.stringify(value));
  renameSync(temporary, file);
}
export const digest = value => createHash('sha256').update(value).digest('hex');

// Include paths as well as content. Do not silently follow a link outside the build.
export function tree(directory, entries, normalize = (_name, data) => data) {
  const hash = createHash('sha256');
  function visit(name) {
    const file = path.join(directory, name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) { hash.update(JSON.stringify([name, null])); return; }
    if (stat.isDirectory()) {
      for (const child of readdirSync(file).sort()) visit(name ? name + '/' + child : child);
    } else if (stat.isFile()) {
      hash.update(JSON.stringify([name, digest(normalize(name, readFileSync(file)))]));
    } else throw new Error('Unsupported build input: ' + name);
  }
  entries.forEach(visit);
  return hash.digest('hex');
}

const manifests = ['package.json', 'apps/pdfit/package.json', 'packages/pdfit/package.json', 'apps/pdfit/docker/package.json'];
export function normalizeVersion(name, bytes) {
  if (name !== 'package-lock.json' && !manifests.includes(name)) return bytes;
  const json = JSON.parse(bytes);
  delete json.version;
  if (name === 'package-lock.json') {
    for (const entry of ['', 'apps/pdfit', 'packages/pdfit']) delete json.packages[entry].version;
  }
  return JSON.stringify(json);
}
const toolchain = [process.version, process.platform, process.arch, process.versions.modules];
export function dependencyKey() {
  return digest(JSON.stringify([...toolchain, tree(root, [
    'package-lock.json', '.npmrc', 'package.json', 'packages/pdfit/vendor',
    ...workspaces.map(dir => dir + '/package.json'),
  ], normalizeVersion)]));
}
export function buildKey({ excludeServer = false } = {}) {
  const entries = ['scripts/compile.mjs', 'scripts/build-workspace.mjs', 'scripts/build-state.mjs',
    'scripts/sync-shared-runtime.mjs', 'apps/pdfit/index.html', 'apps/pdfit/viewer/index.html',
    'apps/pdfit/docker/package.json', 'apps/pdfit/vite.config.ts'];
  for (const dir of workspaces) {
    for (const name of ['src', 'scripts', 'assets', 'public', ...readdirSync(path.join(root, dir)).filter(n => /^tsconfig.*\.json$|^\.env($|\.)/.test(n))]) {
      if (excludeServer && dir === 'apps/pdfit' && name === 'tsconfig.server.json') continue;
      entries.push(dir + '/' + (excludeServer && dir === 'apps/pdfit' && name === 'src' ? 'src/front' : name));
    }
  }
  const env = Object.keys(process.env).filter(n => n.startsWith('VITE_') || n === 'NODE_ENV').sort().map(n => [n, process.env[n]]);
  return digest(JSON.stringify([dependencyKey(), env, tree(root, entries, normalizeVersion)]));
}
export function testKey() {
  const entries = ['scripts', 'docker-compose.yml', 'docker-compose.override.yml'];
  for (const dir of workspaces) {
    const tests = dir + '/tests/';
    for (const name of readdirSync(path.join(root, tests)).sort()) {
      if (!['reports', 'plans'].includes(name)) entries.push(tests + name);
    }
  }
  return tree(root, entries);
}
export const app = path.join(root, 'apps/pdfit/dist');
export const html = ['index.html', 'viewer/index.html'];
const shared = 'node_modules/@pdfit/pdfit/package.json';
const tag = /<meta name="pdfit-version" content="\d+\.\d+\.\d+">/g;
export function stamp(text, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || text.match(tag)?.length !== 1) throw new Error('Missing or invalid PDFit version');
  return text.replace(tag, '<meta name="pdfit-version" content="' + version + '">');
}
export function outputKey() {
  if (!existsSync(path.join(app, 'index.html'))) return null;
  return tree(root, workspaces.map(dir => dir + '/dist'), (name, data) => {
    const relative = name.slice('apps/pdfit/dist/'.length);
    if (!name.startsWith('apps/pdfit/dist/')) return data;
    if (html.includes(relative)) return stamp(data.toString(), '0.0.0');
    if (relative === shared) return normalizeVersion('packages/pdfit/package.json', data);
    return data;
  });
}
export function refreshVersion() {
  const version = readJson(path.join(root, 'apps/pdfit/package.json')).version;
  for (const name of [...html, shared]) {
    const file = path.join(app, name);
    const old = readFileSync(file, 'utf8');
    const next = name === shared ? readFileSync(path.join(root, 'packages/pdfit/package.json'), 'utf8') : stamp(old, version);
    if (old !== next) writeFileSync(file, next);
  }
}
