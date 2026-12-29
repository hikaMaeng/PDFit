// Copies non-TypeScript source assets that the emitted JavaScript imports.
// tsc emits imported JSON only when the source path is outside node_modules, so
// a checkout installed with `npm install <git url>` (under node_modules) would
// otherwise ship dist/front/i18n/uiText.js without its ./catalog/*.json files.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assets = [
  { from: 'src/front/i18n/catalog', to: 'dist/front/i18n/catalog' },
  { from: 'src/front/viewer/text-selection/assets', to: 'dist/front/viewer/text-selection/assets' },
  { from: 'src/front/viewer/hand-gestures/assets', to: 'dist/front/viewer/hand-gestures/assets' },
  { from: 'src/front/components/clips/assets', to: 'dist/front/components/clips/assets' },
  { from: 'src/front/components/stickers/assets', to: 'dist/front/components/stickers/assets' },
  { from: 'src/front/components/book-comments/assets', to: 'dist/front/components/book-comments/assets' },
  { from: 'src/front/pages/home/media', to: 'dist/front/pages/home/media' },
  { from: 'src/server/book-bot/assets', to: 'dist/server/book-bot/assets' },
];

for (const asset of assets) {
  const source = path.join(packageDir, asset.from);
  const target = path.join(packageDir, asset.to);
  if (!existsSync(source)) throw new Error(`Missing asset source: ${asset.from}`);
  mkdirSync(target, { recursive: true });
  cpSync(source, target, { recursive: true, force: true });
  console.log(`[@pdfit/pdfit] copied ${readdirSync(target).length} files to ${asset.to}`);
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const models = {
  gesture_recognizer: '97952348cf6a6a4915c2ea1496b4b37ebabc50cbbf80571435643c455f2b0482',
  face_landmarker: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
};
for (const [name, expected] of Object.entries(models)) {
  const target = path.join(packageDir, `dist/front/viewer/hand-gestures/assets/${name}.task`);
  if (existsSync(target) && sha256(readFileSync(target)) === expected) continue;
  const cache = path.join(packageDir, '.turbo/models', name + '.task');
  if (existsSync(cache) && sha256(readFileSync(cache)) === expected) {
    cpSync(cache, target);
    continue;
  }
  const response = await fetch(`https://storage.googleapis.com/mediapipe-models/${name}/${name}/float16/1/${name}.task`, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`${name} model download failed (HTTP ${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== expected) throw new Error(`${name} model SHA-256 mismatch`);
  mkdirSync(path.dirname(cache), { recursive: true });
  writeFileSync(cache, bytes);
  writeFileSync(target, bytes);
}
