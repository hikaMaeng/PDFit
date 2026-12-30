import { withDevLock } from './dev-lock.mjs';
import { execFileSync, execSync } from 'node:child_process';
import path from 'node:path';
import { root, save } from './build-state.mjs';
import { cacheBuild, inputs, verifiedBuild } from './verified-build.mjs';

const args = process.argv.slice(2);
const options = { cwd: root, stdio: 'inherit', windowsHide: true };
if (args.length && (args.length !== 1 || args[0] !== '--check')) {
  throw new Error('Usage: node scripts/dev-finish.mjs [--check]');
}
const cache = path.join(root, '.turbo');
withDevLock(cache, waited => {
  if (!args.length && !waited) {
    save(path.join(cache, 'verified-build.json'), null);
    execFileSync(process.execPath, ['scripts/ensure-dependencies.mjs'], options);
    const before = inputs();
    for (const command of ['verify:repo', 'build:pdfit', 'verify:pdfit', 'test:release -- --reuse-passed']) {
      execSync('npm run ' + command, options);
    }
    cacheBuild(before);
  }
  const data = verifiedBuild();
  console.log(JSON.stringify({ status: 'DEV_VERIFIED', build: data.build, output: data.output, image: data.image }));
}, args.length ? 0 : undefined);
