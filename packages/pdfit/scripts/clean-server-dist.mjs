import { existsSync, realpathSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const outputs = process.argv.includes('--all') ? ['server', 'front', 'client', 'common', 'shared'] : ['server'];
for (const name of outputs) {
  const output = path.join(packageDir, 'dist', name);
  if (!existsSync(output)) continue;
  if (realpathSync(output) !== output || !statSync(output).isDirectory()) {
    throw new Error('Unexpected build output path: ' + output);
  }
  rmSync(output, { recursive: true });
}
