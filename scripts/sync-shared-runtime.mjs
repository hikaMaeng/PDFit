import { cpSync, existsSync, mkdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const [, , appDirArg] = process.argv;
if (!appDirArg) {
  throw new Error('Usage: node scripts/sync-shared-runtime.mjs <app-dir>');
}

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const appDir = path.resolve(root, appDirArg);
const apps = ['apps/pdfit', 'apps/service'].map((name) => path.join(root, name));
if (!apps.includes(appDir) || realpathSync(appDir) !== appDir) {
  throw new Error(`Unsupported PDFit app path: ${appDirArg}`);
}
const packageDir = path.join(root, 'packages/pdfit');
const sourceDist = path.join(packageDir, 'dist');
const sourcePackageJson = path.join(packageDir, 'package.json');
const runtimePackageDir = path.join(appDir, 'dist/node_modules/@pdfit/pdfit');
const runtimeDist = path.join(runtimePackageDir, 'dist');

if (!existsSync(sourceDist)) {
  throw new Error('Shared package dist is missing. Build packages/pdfit first.');
}

mkdirSync(runtimePackageDir, { recursive: true });
if (realpathSync(runtimePackageDir) !== runtimePackageDir) {
  throw new Error(`Unexpected shared runtime path: ${runtimePackageDir}`);
}

if (existsSync(runtimeDist)) {
  if (realpathSync(runtimeDist) !== runtimeDist || !statSync(runtimeDist).isDirectory()) {
    throw new Error(`Unexpected shared runtime build output path: ${runtimeDist}`);
  }
  rmSync(runtimeDist, { recursive: true });
}
cpSync(sourceDist, runtimeDist, { recursive: true });
cpSync(sourcePackageJson, path.join(runtimePackageDir, 'package.json'), { force: true });

// The tarball is a file dependency in the workspace. Deploy real files so a
// container or an extracted release never depends on the checkout's install.
const fromShared = createRequire(sourcePackageJson);
const comicai = path.resolve(path.dirname(fromShared.resolve('@comicai/core/story')), '..');
const compiledComicai = path.join(appDir, 'dist/node_modules/@comicai/core');
mkdirSync(compiledComicai, { recursive: true });
cpSync(path.join(comicai, 'dist'), path.join(compiledComicai, 'dist'), { recursive: true });
cpSync(path.join(comicai, 'package.json'), path.join(compiledComicai, 'package.json'), { force: true });

console.log(`Synced shared runtime into ${path.relative(root, runtimePackageDir)}`);
