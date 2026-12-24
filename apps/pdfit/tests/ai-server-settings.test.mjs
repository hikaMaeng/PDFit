import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createSettingsRouter } from '../dist/server/routes/settings.js';

test('any account saves any AI server address and a pasted chat endpoint is stored as its base URL', async () => {
  const saved = [];
  const store = {
    createAiServer: async input => saved.push(input.url),
    updateAiServer: async (id, patch) => { saved.push(patch.url); return { id }; },
    listAiServers: async () => [{ id: 1 }],
  };
  const app = express().use(express.json())
    .use(createSettingsRouter(store, {}, () => assert.fail('saving must not call the server')));
  const listener = app.listen(0, '127.0.0.1');
  await new Promise(resolve => listener.once('listening', resolve));
  const call = (method, path, body) => fetch(`http://127.0.0.1:${listener.address().port}${path}`, {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    for (const url of ['https://openrouter.ai/api/v1/chat/completions', 'https://openrouter.ai/api/v1',
      'http://192.168.0.10:1234/v1/']) {
      assert.equal((await call('POST', '/ai-servers', { name: 'server', url })).status, 201);
    }
    assert.equal((await call('PATCH', '/ai-servers/1', { url: 'http://localhost:8080/v1/chat/completions/' })).status, 200);
    assert.deepEqual(saved, ['https://openrouter.ai/api/v1', 'https://openrouter.ai/api/v1',
      'http://192.168.0.10:1234/v1/', 'http://localhost:8080/v1']);
  } finally {
    listener.close();
  }
});
