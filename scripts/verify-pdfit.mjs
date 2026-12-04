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

const serviceBundle = readFileSync(path.join(dist, serviceEntry.file), 'utf8');
const viewerBundle = readFileSync(path.join(dist, viewerEntry.file), 'utf8');
assert(serviceEntry.file !== viewerEntry.file, 'The integrated app needs separate service and viewer entries.');
assert(serviceBundle.includes('/settings'), 'Integrated service bundle is missing the settings route.');
assert(viewerBundle.includes('PDF Viewer'), 'Integrated viewer bundle is missing viewer entry content.');

console.log('verify:pdfit artifact checks passed');
