import { existsSync, realpathSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const serverDist = path.join(packageDir, 'dist', 'server');

if (existsSync(serverDist)) {
  if (realpathSync(serverDist) !== serverDist || !statSync(serverDist).isDirectory()) {
    throw new Error(`Unexpected server build output path: ${serverDist}`);
  }
  rmSync(serverDist, { recursive: true });
}
