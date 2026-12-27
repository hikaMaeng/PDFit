import { spawn } from 'node:child_process';
import { realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { app, buildKey, dependencyKey, outputKey, receipt, refreshVersion, root, save, tree, workspaces } from './build-state.mjs';

function run(dir, target = 'build') {
  return new Promise((resolve, reject) => {
    const command = target === 'build:server' ? 'npm run build:server' : 'npm run build';
    const child = spawn(command, {
      cwd: path.join(root, dir), shell: true, stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(dir + ' ' + target + ' failed: ' + code)));
  });
}

const file = path.join(root, '.turbo/workspace.json');
const input = buildKey();
const prior = receipt(file);
let intact = false;
try { intact = !!prior?.output && prior.output === outputKey(); } catch { /* rebuild invalid HTML or manifests */ }
if (prior?.input === input && intact) {
  refreshVersion();
  console.log('[build] reused verified workspace outputs');
} else {
  save(file, null);
  const toolchain = dependencyKey() + tree(root, ['scripts/compile.mjs', 'scripts/build-state.mjs', 'scripts/build-workspace.mjs']);
  const shared = workspaces.slice(0, -1);
  const packages = shared.map(dir => toolchain + tree(path.join(root, dir),
    ['src', 'scripts', 'assets', 'public', 'tsconfig.json', 'tsconfig.front.json']));
  const results = await Promise.allSettled(shared.map((dir, i) =>
    intact && prior.packages?.[i] === packages[i] ? undefined : run(dir)));
  for (const result of results) if (result.status === 'rejected') throw result.reason;

  const server = tree(root, ['apps/pdfit/src/server', 'apps/pdfit/tsconfig.server.json']);
  const front = buildKey({ excludeServer: true });
  if (intact && prior.front === front && server !== prior.server) {
    const dir = path.join(app, 'server');
    if (realpathSync(dir) !== dir) throw new Error('Unexpected server build directory');
    rmSync(dir, { recursive: true });
    await run('apps/pdfit', 'build:server');
  } else {
    await run('apps/pdfit');
  }
  if (input !== buildKey()) throw new Error('Build inputs changed during compilation');
  refreshVersion();
  const output = outputKey();
  if (!output) throw new Error('Missing workspace output');
  save(file, { input, output, packages, front, server });
}
