import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const dist = path.join(root, 'apps/pdfit/dist');
const settingsRoute = path.join(dist, 'server/routes/settings.js');
const manifestPath = path.join(dist, '.vite/manifest.json');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

assert(existsSync(dist), 'apps/pdfit/dist is missing.');
assert(existsSync(settingsRoute), 'Integrated artifact is missing settings.js.');
assert(existsSync(path.join(dist, 'viewer/index.html')), 'Integrated viewer entry is missing.');

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const serviceEntry = manifest['index.html'];
const viewerEntry = manifest['viewer/index.html'];
assert(serviceEntry?.file && viewerEntry?.file, 'Integrated manifest is missing service/viewer entries.');

function includesInEntry(entry, text) {
  const pending = [entry];
  const visited = new Set();
  while (pending.length) {
    const key = pending.pop();
    if (visited.has(key)) continue;
    visited.add(key);
    const chunk = manifest[key];
    assert(chunk?.file, `Integrated manifest is missing ${key}.`);
    if (readFileSync(path.join(dist, chunk.file), 'utf8').includes(text)) return true;
    pending.push(...(chunk.imports ?? []), ...(chunk.dynamicImports ?? []));
  }
  return false;
}
assert(serviceEntry.file !== viewerEntry.file, 'The integrated app needs separate service and viewer entries.');
assert(includesInEntry('index.html', '/settings'), 'Integrated service bundle is missing the settings route.');
assert(includesInEntry('viewer/index.html', 'PDF Viewer'), 'Integrated viewer bundle is missing viewer entry content.');
assert(existsSync(path.join(dist, 'node_modules/@pdfit/bot2/dist/server/index.js')), 'Integrated artifact is missing Bot2 runtime.');
assert(includesInEntry('viewer/index.html', '/api/bot2'), 'Integrated viewer bundle is missing Bot2.');
assert(existsSync(path.join(dist, 'node_modules/@pdfit/librarian/dist/server/index.js')), 'Integrated artifact is missing the librarian runtime.');
assert(includesInEntry('index.html', '/api/librarian'), 'Integrated service bundle is missing the librarian.');

console.log('verify:pdfit artifact checks passed');
