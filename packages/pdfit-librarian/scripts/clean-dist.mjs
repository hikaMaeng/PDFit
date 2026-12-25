import { existsSync, lstatSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const dist = path.join(root, 'dist');
if (existsSync(dist)) {
  if (realpathSync(dist) !== dist || !lstatSync(dist).isDirectory()) throw new Error(`Unexpected Librarian build directory: ${dist}`);
  rmSync(dist, { recursive: true });
}
