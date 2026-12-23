import test from 'node:test';
import assert from 'node:assert/strict';
import { createBot2Media } from '../dist/server/services/bot2Media.js';

const fixture = (request) => {
  const roles = [];
  const queues = [];
  const settings = {
    async resolveMedia(role) {
      roles.push(role);
      return { server: { url: 'http://configured.example/v1' }, model: { name: `${role}-default`, voice: 'reader', quality: 'medium' },
        headers: { Authorization: 'Bearer fixture' }, timeoutMs: 30_000,
        requestQueue: { run: async (options, operation) => { queues.push(options); return operation(options.signal); } } };
    },
  };
  return { media: createBot2Media(settings, request), roles, queues };
};

test('Bot2 uses the configured image role and account request queue', async () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1]);
  const { media, roles, queues } = fixture(async (url, options) => {
    assert.equal(String(url), 'http://configured.example/v1/images/generations');
    assert.equal(options.headers.get('authorization'), 'Bearer fixture');
    assert.deepEqual(JSON.parse(options.body), { model: 'image-default', prompt: 'A concept illustration', size: '1024x1024', quality: 'medium', n: 1, output_format: 'png', response_format: 'b64_json' });
    return Response.json({ data: [{ b64_json: png.toString('base64') }] });
  });
  assert.deepEqual(await media.generateImage('A concept illustration', new AbortController().signal), { bytes: png, mimeType: 'image/png' });
  assert.deepEqual(roles, ['image']);
  assert.equal(queues.length, 1);
});

test('Bot2 uses the selected narration voice and returns audio bytes', async () => {
  const audio = Buffer.from([73, 68, 51, 0]);
  const { media, roles, queues } = fixture(async (url, options) => {
    assert.equal(String(url), 'http://configured.example/v1/audio/speech');
    assert.deepEqual(JSON.parse(options.body), { model: 'tts-default', voice: 'reader', input: 'Read this', response_format: 'mp3' });
    return new Response(audio, { headers: { 'Content-Type': 'audio/mpeg' } });
  });
  assert.deepEqual(await media.synthesizeAudio('Read this', new AbortController().signal), { bytes: audio, mimeType: 'audio/mpeg' });
  assert.deepEqual(roles, ['tts']);
  assert.equal(queues.length, 1);
});
