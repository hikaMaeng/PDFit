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

const handModel = path.join(packageDir, 'dist/front/viewer/hand-gestures/assets/gesture_recognizer.task');
const modelSha256 = '97952348cf6a6a4915c2ea1496b4b37ebabc50cbbf80571435643c455f2b0482';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
if (!existsSync(handModel) || sha256(readFileSync(handModel)) !== modelSha256) {
  const response = await fetch('https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task', {
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`Gesture Recognizer model download failed (HTTP ${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== modelSha256) throw new Error('Gesture Recognizer model SHA-256 mismatch');
  writeFileSync(handModel, bytes);
}
