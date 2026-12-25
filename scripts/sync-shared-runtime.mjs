import { cpSync, existsSync, mkdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , appDirArg] = process.argv;
if (!appDirArg) {
  throw new Error('Usage: node scripts/sync-shared-runtime.mjs <app-dir>');
}

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const appDir = path.resolve(root, appDirArg);
if (appDir !== path.join(root, 'apps/pdfit') || realpathSync(appDir) !== appDir) {
  throw new Error(`Unsupported PDFit app path: ${appDirArg}`);
}
for (const [workspace, name] of [['pdfit', 'pdfit'], ['pdfit-bot2', 'bot2'], ['pdfit-librarian', 'librarian']]) {
  const packageDir = path.join(root, 'packages', workspace);
  const sourceDist = path.join(packageDir, 'dist');
  const runtimePackageDir = path.join(appDir, 'dist/node_modules/@pdfit', name);
  const runtimeDist = path.join(runtimePackageDir, 'dist');
  if (!existsSync(sourceDist)) throw new Error(`Package dist is missing. Build packages/${workspace} first.`);
  mkdirSync(runtimePackageDir, { recursive: true });
  if (realpathSync(runtimePackageDir) !== runtimePackageDir) throw new Error(`Unexpected shared runtime path: ${runtimePackageDir}`);
  if (existsSync(runtimeDist)) {
    if (realpathSync(runtimeDist) !== runtimeDist || !statSync(runtimeDist).isDirectory()) {
      throw new Error(`Unexpected shared runtime build output path: ${runtimeDist}`);
    }
    rmSync(runtimeDist, { recursive: true });
  }
  cpSync(sourceDist, runtimeDist, { recursive: true });
  cpSync(path.join(packageDir, 'package.json'), path.join(runtimePackageDir, 'package.json'), { force: true });
  console.log(`Synced shared runtime into ${path.relative(root, runtimePackageDir)}`);
}
