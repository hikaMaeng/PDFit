import assert from 'node:assert/strict';
import test from 'node:test';
import { comicAiRequest } from '../dist/server/services/comicAiRequest.js';

test('only the configured origin receives authenticated ComicAI requests', async () => {
  const requests = [];
  const send = comicAiRequest('http://comicai.test:18330', async (url, init) => {
    requests.push([String(url), init]);
    return new Response();
  });
  const headers = { Authorization: 'Bearer test-key' };
  assert.throws(() => send('http://comicai.test:19490/v1/sets', { headers }));
  await send('http://comicai.test:18330/v1/sets', { headers });
  assert.deepEqual(requests, [['http://comicai.test:18330/v1/sets', { headers, redirect: 'error' }]]);
});
