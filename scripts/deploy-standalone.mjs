import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

const node = process.execPath;

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(node, ['scripts/ensure-env.mjs']);
const settings = parseEnv(readFileSync('.env', 'utf8'));
const modelPath = process.env.PDFIT_COMIC_MODEL_PATH ?? settings.PDFIT_COMIC_MODEL_PATH;
const compose = ['compose', '--profile', 'standalone', '-f', 'docker-compose.yml'];
if (modelPath) {
  const checkpoint = path.resolve(modelPath);
  if (!statSync(path.join(checkpoint, 'model_index.json'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('PDFIT_COMIC_MODEL_PATH must contain a Diffusers model_index.json');
  }
  process.env.PDFIT_COMIC_MODEL_PATH = checkpoint.replaceAll('\\', '/');
  compose.push('-f', 'apps/pdfit/docker/compose.comicai.yml');
}

run('docker', [...compose, 'config', '--quiet']);
run(node, ['scripts/ensure-docker-library-volume.mjs']);
run(node, [process.env.npm_execpath, 'run', 'build:pdfit']);
// Build before the existing runtime is replaced.
run('docker', [...compose, 'build', 'pdfit']);
run('docker', [...compose, 'up', '-d', '--no-build', '--wait', '--wait-timeout', '120', 'pdfit']);
run(node, ['scripts/refresh-pdfit-library.mjs']);
