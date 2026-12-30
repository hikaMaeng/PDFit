import { readFile } from 'node:fs/promises';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';

let ids: Promise<number[]> | undefined;
let cached: { weight: number; values: Record<string, number> } | undefined;

export async function koreanTokenBias(model: string, weight: number) {
  if (!/^(?:qwen\/)?qwen4-35b(?:-a3b)?$/i.test(model)) return;
  if (cached?.weight === weight) return cached.values;
  ids ??= readFile(new URL('../book-bot/assets/qwen4-35b-han-kana-ids.json.gz', import.meta.url))
    .then(promisify(gunzip))
    .then(bytes => JSON.parse(bytes.toString('utf8')) as number[]);
  const values = Object.fromEntries((await ids).map(id => [id, weight]));
  cached = { weight, values };
  return values;
}
