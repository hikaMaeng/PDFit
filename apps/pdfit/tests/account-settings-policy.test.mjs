import assert from 'node:assert/strict';
import test from 'node:test';
import { permitsModelUrl, relayTarget } from '../dist/server/accounts/settings.js';
import { createComicAiImageHandler } from '../dist/server/services/comicAiImage.js';
import { parseGestureSettings } from '@pdfit/pdfit/common/protocol/media-inputs';

test('model access stays within the approved base path', () => {
  const bases = ['https://models.example/v1/'];
  for (const path of ['/v1', '/v1/chat/completions', '/v1/images/generations', '/v1/embeddings', '/v1/audio/speech']) {
    assert.ok(permitsModelUrl(bases, new URL(path, bases[0])));
  }
  for (const path of ['/v10', '/admin', '/v1/../admin', 'http://models.example/v1', 'https://other.example/v1',
    'https://user@models.example/v1', 'https://models.example:9000/v1']) {
    assert.equal(permitsModelUrl(bases, new URL(path, bases[0])), false);
  }
});

test('the relay selects the originating workspace and rejects unknown routes', () => {
  for (const route of ['a'.repeat(40), 'b'.repeat(40)]) {
    assert.deepEqual(relayTarget({ connectionVersion: route + '.v1' }), { database: 'pdfit_a_' + route, revision: 'v1' });
    for (const connectionVersion of [route + '.', 'z.v1', route + '.v1.extra']) assert.equal(relayTarget({ connectionVersion }), null);
  }
  assert.equal(relayTarget({ connectionVersion: 'old' }), undefined);
});

test('an image job cannot silently switch to a changed model or another account connection', async () => {
  const endpoint = { server: { id: 1, connectionVersion: 'current' }, model: { id: 'img', name: 'art' } };
  const handler = createComicAiImageHandler({ resolveMedia: async () => endpoint }, () => assert.fail('no network'));
  for (const change of [{ modelId: 'new' }, { serverId: 2 }, { connectionVersion: 'other' }, { model: 'new' }]) {
    let status;
    const selection = { serverId: 1, modelId: 'img', connectionVersion: 'current', model: 'art', ...change };
    await handler({ body: { selection, prompt: 'book', size: '1024x1024', quality: 'auto', references: [] } },
      { once() {}, off() {}, status(value) { status = value; return this; }, json() {} }, assert.fail);
    assert.equal(status, 409);
  }
});

test('gesture data accepts empty lists and rejects invalid actions and duplicate IDs', () => {
  const rule = { id: 'abc', name: '', trigger: 'once', mix: false, command: 'nextPage',
    conditions: [{ target: 'handPose', action: 'Pointing_Up' }] };
  assert.equal(parseGestureSettings({ rules: [rule] }).rules[0].command, 'nextPage');
  assert.deepEqual(parseGestureSettings({ rules: [] }), { rules: [] });
  for (const rules of [[rule, rule], [{ ...rule, command: 'bad' }], [{ ...rule, conditions: [{}] }], [null]]) {
    assert.equal(parseGestureSettings({ rules }), undefined);
  }
});

test('image relay uses the selected account headers and limits the imported override to its original model', async () => {
  for (const [account, model, expected] of [['alpha', 'art', 'legacy'], ['beta', 'new', 'new']]) {
    const endpoint = {
      server: { id: 1, url: 'https://images.example/v1', connectionVersion: account },
      model: { id: 'img', name: model }, headers: { Authorization: account },
      requestQueue: { run: (_, task) => task(new AbortController().signal) },
    };
    const sent = [];
    const handler = createComicAiImageHandler({ resolveMedia: async () => endpoint }, async (url, init) => {
      sent.push([url.pathname, init.headers.get('Authorization'), JSON.parse(init.body).model]);
      return new Response(null, { status: 200 });
    }, { importedImage: { serverId: 1, modelId: 'img', name: 'art', override: 'legacy' } });
    const selection = { serverId: 1, modelId: 'img', connectionVersion: account, model };
    let status;
    await handler({ body: { selection, prompt: 'book', size: '1024x1024', quality: 'auto', references: [] } },
      { once() {}, off() {}, status(value) { status = value; return this; }, type() {}, end() {} }, assert.fail);
    assert.equal(status, 200);
    assert.deepEqual(sent, [['/v1/images/generations', account, expected]]);
  }
});
