// Run after building the package. Write the manifest last so a reader always sees a complete set.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { decodePng, readCatalog } from '../packages/pdfit/dist/server/api/annotations/files.js';

const [, , input, output] = process.argv;
if (!input || !output) throw new Error('Usage: node scripts/sticker-catalog.mjs <source directory> <public directory>');
const files = JSON.parse(await readFile(path.join(input, 'tags.json'), 'utf8'));
const credits = await readFile(path.join(input, 'credits.json'), 'utf8').then(JSON.parse, error => {
  if (error.code !== 'ENOENT') throw error;
});
const stickers = [];
await mkdir(output, { recursive: true });
for (const [name, tags] of Object.entries(files)) {
  if (!/^[^/\\:]+\.png$/i.test(name)) throw new Error('Expected a PNG filename');
  const { png, width, height } = await decodePng(await readFile(path.join(input, name)));
  const id = 'public-' + createHash('sha256').update(png).digest('hex');
  if (png.length > 5 * 1024 * 1024) throw new Error('Re-encoded PNG exceeds 5 MiB');
  const credit = credits?.files?.[name];
  if (credit && !Object.hasOwn(credits.sources, credit)) throw new Error('Unknown credit for ' + name);
  stickers.push({ id, width, height, tags, credit });
  const file = path.join(output, id + '.png');
  try { await writeFile(file, png, { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST' || !(await readFile(file)).equals(png)) throw error;
  }
}
const manifest = Buffer.from(JSON.stringify({ version: 1, credits: credits?.sources, stickers }, null, 2) + '\n');
if (manifest.length > 1024 * 1024) throw new Error('Catalog exceeds 1 MiB');
readCatalog(manifest);
const temporary = path.join(output, randomUUID() + '.tmp');
await writeFile(temporary, manifest);
await rename(temporary, path.join(output, 'catalog.json'));
console.log('Catalog ready, PNG count = ' + stickers.length);
