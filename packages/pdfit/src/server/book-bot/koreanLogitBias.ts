import { readFile } from 'node:fs/promises';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';

let qwen4Bias: Promise<Record<string, number>> | undefined;

// See docs/book-bot.md#korean-token-bias.
export async function bookBotKoreanLogitBias(model: string, language?: string): Promise<Record<string, number> | undefined> {
  if (language !== 'ko' || !/^(?:qwen\/)?qwen4-35b(?:-a3b)?$/i.test(model)) return undefined;
  qwen4Bias ??= readFile(new URL('./assets/qwen4-35b-han-kana-ids.json.gz', import.meta.url))
    .then(promisify(gunzip))
    .then(bytes => Object.fromEntries((JSON.parse(bytes.toString('utf8')) as number[]).map(id => [id, -80])));
  return qwen4Bias;
}
