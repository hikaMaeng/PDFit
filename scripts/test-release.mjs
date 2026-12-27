import './build-workspace.mjs';
import { spawnSync, spawn } from 'node:child_process';
import path from 'node:path';
import { buildKey, outputKey, receipt, root, save, testKey } from './build-state.mjs';

const file = path.join(root, '.turbo/release-tests.json');
function identity() {
  const image = spawnSync('docker', ['image', 'inspect', 'pgvector/pgvector:pg17', '--format', '{{.Id}}'],
    { encoding: 'utf8', windowsHide: true });
  if (image.status !== 0 || !image.stdout.trim()) return null;
  return [buildKey(), outputKey(), testKey(), image.stdout.trim()].join('/');
}
// The first integration run can pull the image automatically.
const before = identity();
if (before && process.argv.includes('--reuse-passed') && receipt(file)?.passed === before) {
  console.log('[release] reused passing tests for verified inputs and outputs');
} else {
  save(file, null);
  const runs = ['packages/pdfit/scripts/test-integration.mjs', 'scripts/test-units.mjs'].map(script =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [script], { cwd: root, stdio: 'inherit' });
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve() : reject(new Error(script + ' failed: ' + code)));
    }));
  const results = await Promise.allSettled(runs);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  if (before) {
    if (identity() !== before) throw new Error('Release inputs changed during testing');
    save(file, { passed: before });
  }
}
