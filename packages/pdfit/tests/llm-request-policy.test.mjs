import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { streamAiChatCompletion, streamAiCompletion } from '../dist/server/services/aiModelRequest.js';

const url = 'http://example.test/v1/chat/completions';

test('model transport rejects output token parameters before sending the request', async () => {
  const request = () => assert.fail('The model must not receive the request');
  await assert.rejects(streamAiCompletion(url, { max_tokens: 5000 }, { request }), { code: 'OUTPUT_TOKEN_PARAMETER' });
  await assert.rejects(streamAiChatCompletion(url, { generationConfig: { maxOutputTokens: 1024 } }, { request }),
    { code: 'OUTPUT_TOKEN_PARAMETER' });
  await assert.rejects(streamAiCompletion(url, { options: { num_predict: 500 } }, { request }),
    { code: 'OUTPUT_TOKEN_PARAMETER' });
});

test('model transport treats tool schemas and quoted text as request data', async () => {
  const tools = [{ type: 'function', function: { parameters: { properties: { max_tokens: { type: 'integer' } } } } }];
  const messages = [{ role: 'user', content: 'What is max_tokens?' }];
  const request = async (_url, { body }) => {
    assert.deepEqual(JSON.parse(body), { tools, messages, stream: true });
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'An output limit.' } }] });
  };
  assert.equal(await streamAiCompletion(url, { tools, messages }, { request }), 'An output limit.');
});

test('source verification rejects output token keys in all workspaces', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pdfit-llm-policy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../scripts/check-llm-request-parameters.mjs', import.meta.url));
  for (const [module, source] of [
    ['apps/pdfit', 'send({ max_completion_tokens: 8192 });'],
    ['apps/service', 'send({ generationConfig: { maxOutputTokens: 1000 } });'],
    ['packages/service_domain', 'send({ options: { ["num_predict"]: 123 } });'],
  ]) {
    const directory = join(root, module, 'src');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'fixture.ts'), source);
  }
  const rejected = spawnSync(process.execPath, [script, root], { encoding: 'utf8' });
  assert.equal(rejected.status, 1, rejected.stderr);
  for (const key of ['max_completion_tokens', 'maxOutputTokens', 'num_predict']) {
    assert.ok(rejected.stderr.includes(`LLM requests may not set ${key}.`));
  }
});
