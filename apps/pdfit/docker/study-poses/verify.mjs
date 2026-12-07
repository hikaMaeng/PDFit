import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

const catalog = JSON.parse(await readFile(new URL('catalog.json', import.meta.url), 'utf8'));
assert.equal(catalog.version, 1);
assert.equal(catalog.items.length, 490);
assert.equal(catalog.items.filter(({ origin }) => origin === 'curated').length, 365);
assert.equal(catalog.items.filter(({ origin }) => origin === 'upstream').length, 125);
assert.deepEqual((await readdir(new URL('images/', import.meta.url))).sort(), catalog.items.map(({ file }) => file).sort());

let bytes = 0;
const hashes = /^[0-9a-f]{64}$/;
for (const item of catalog.items) {
  assert.match(item.id, /^[a-z0-9_]+$/i);
  assert.equal(item.file, `${item.id}.webp`);
  assert.match(item.sourceSha256, hashes);
  const image = await readFile(new URL(`images/${item.file}`, import.meta.url));
  assert.equal(image.length, item.bytes, item.id);
  assert.equal(image.toString('ascii', 8, 12), 'WEBP', item.id);
  assert.equal(createHash('sha256').update(image).digest('hex'), item.sha256, item.id);
  bytes += image.length;
}
console.log(JSON.stringify({ source: catalog.source, images: catalog.items.length, bytes }));
