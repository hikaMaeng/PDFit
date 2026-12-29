import test from 'node:test';
import assert from 'node:assert/strict';
import { relayReference, viewerModelHeaders } from '../dist/server/services/viewerModelHeaders.js';

test('fixed pins are scoped to one viewer conversation and request IDs to one model call', () => {
  const config = { 'X-Session-Id': 'fixed', 'x-apibond-session-id': 'pin', 'X-Request-ID': 'request', Authorization: 'keep' };
  const first = viewerModelHeaders(config, 'conversation-a', 'model-a');
  const next = viewerModelHeaders(config, 'conversation-a', 'model-a');
  assert.equal(first['X-Session-Id'], first['x-apibond-session-id']);
  assert.equal(first['X-Session-Id'], next['X-Session-Id']);
  assert.notEqual(first['X-Request-ID'], next['X-Request-ID']);
  assert.equal(first.Authorization, 'keep');
  assert.equal(config['X-Session-Id'], 'fixed');
  assert.notEqual(relayReference(first), relayReference(viewerModelHeaders(config, 'conversation-b', 'model-a')));
  assert.notEqual(relayReference(first), relayReference(viewerModelHeaders(config, 'conversation-a', 'model-b')));
});

test('unconfigured sessions start without a pin and display only a fingerprint of the relay response', () => {
  assert.deepEqual(viewerModelHeaders({}, 'conversation', 'model'), {});
  assert.equal(relayReference({}), undefined);
  const ref = relayReference({}, 'apibond-sample');
  assert.match(ref, /^[0-9a-f]{12}$/);
  assert.equal(ref, relayReference({ 'x-apibond-session-id': 'apibond-sample' }));
});
