import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mountViewerAi, scopeViewerAi } from '../dist/front/viewer/aiLifetime.js';
import { VIEWER_AI_CLOSE, VIEWER_AI_HEADER, ROBO_REACTIONS } from '../dist/common/protocol/viewerAi.js';
import { createViewerAiRouter, onViewerClose, viewerAiSignal, viewerRequestSignal } from '../dist/server/services/viewerAi.js';
import { createOcrRouter } from '../dist/server/routes/ocr.js';
import { EventEmitter } from 'node:events';
import { AiModelQueue } from '../dist/server/services/aiModelQueue.js';

const ai = [
  '/api/book-bot/robo', '/api/book-bot/robo/reflect', '/api/page-translation',
  '/api/ocr/page/speech', '/api/ocr/page/speech/summary', '/api/ocr/page/speech/summary/audio',
  '/api/ocr/page/speech/script', '/api/bot2/turns', '/api/bot2/turns/id/receipt',
  '/api/search/semantic/book', '/api/tags/book/a/b/auto', '/api/tags/folder/a/auto',
  '/api/study-comics', '/api/study-comics/tasks/123/retry', '/api/study-comics/pipeline/rework',
  '/api/study-education/library/sets/123/generate', '/api/study-comics/batch',
];
const unaffected = ['/api/ocr/page', '/api/ocr/page/text-layer', '/api/ocr/scan', '/api/ocr/scan/cancel',
  '/api/bookmarks/123/ocr', '/api/bookmarks/a/b', '/api/librarian/turns', '/api/viewer-state', '/api/annotations'];

test('viewer close aborts only AI, flushes once and gives a restored document a fresh ID', t => {
  const sent = [];
  const original = globalThis.window;
  globalThis.window = new EventTarget();
  t.after(() => { if (original) globalThis.window = original; else delete globalThis.window; });
  t.mock.method(globalThis, 'fetch', async (url, init) => { sent.push({ url, ...init }); });
  const headers = new Headers();
  assert.equal(scopeViewerAi('POST', ai[0], headers), undefined);
  const dispose = mountViewerAi();
  for (const path of unaffected) {
    assert.equal(scopeViewerAi('POST', path, headers), undefined, path);
    assert.equal(headers.has(VIEWER_AI_HEADER), false);
  }
  assert.equal(scopeViewerAi('PUT', '/api/ocr/page/speech/summary', headers), undefined);
  const signals = ai.map(path => scopeViewerAi('POST', path, headers));
  const id = headers.get(VIEWER_AI_HEADER);
  assert.ok(id);
  window.dispatchEvent(new Event('visibilitychange'));
  assert.ok(signals.every(s => s && !s.aborted));
  window.dispatchEvent(new Event('pagehide'));
  window.dispatchEvent(new Event('pagehide'));
  assert.ok(signals.every(s => s.aborted));
  assert.deepEqual(sent, [{ url: VIEWER_AI_CLOSE, method: 'POST', keepalive: true, headers: { [VIEWER_AI_HEADER]: id } }]);
  assert.equal(scopeViewerAi('POST', ai[0], headers).aborted, true);
  window.dispatchEvent(new Event('pageshow'));
  const restored = scopeViewerAi('POST', ai[0], headers);
  assert.notEqual(headers.get(VIEWER_AI_HEADER), id);
  assert.equal(restored.aborted, false);
  dispose();
  assert.ok(restored.aborted);
  assert.equal(sent.length, 2);
  assert.equal(scopeViewerAi('POST', ai[0], headers), undefined);
});

// Exercise middleware and cancellation independently of the HTTP transport.
function workspace() {
  const router = createViewerAiRouter();
  return (id, path = ai[0]) => {
    const req = { path, method: 'POST', get: key => key === VIEWER_AI_HEADER ? id : undefined };
    let status;
    const res = { status(code) { status = code; return this; }, sendStatus(code) { status = code; }, end() {} };
    router.stack[0].handle(req, res, () => { status = 200; });
    return { req, status, signal: viewerAiSignal(req) };
  };
}

test('a close overtaking a start blocks it, but preserves OCR, reader reactions and other accounts', () => {
  const a = workspace(), b = workspace();
  const id = randomUUID(), other = randomUUID();
  const second = a(other).signal, separate = b(id).signal;
  assert.equal(a(id, VIEWER_AI_CLOSE).status, 204);
  for (const path of ai) assert.equal(a(id, path).status, 409, path);
  for (const path of unaffected) assert.equal(a(id, path).signal, undefined, path);
  assert.equal(a(id, ROBO_REACTIONS).signal.aborted, true);
  assert.equal(second.aborted, false);
  assert.equal(separate.aborted, false);
  assert.equal(a('', VIEWER_AI_CLOSE).status, 400);
  assert.equal(a(undefined).signal, undefined);
});

test('one close frees queued and running calls and cancels detached jobs even after a late acknowledgement', async () => {
  const send = workspace();
  const id = randomUUID();
  const queue = new AiModelQueue(1);
  const connection = new AbortController();
  const running = viewerRequestSignal(send(id, '/api/ocr/page/speech').req, connection.signal);
  const queued = send(id, '/api/page-translation').signal;
  const detached = send(id, '/api/study-comics').signal;
  let stopped = 0;
  const cancel = async () => { stopped++; };
  onViewerClose(detached, cancel);
  onViewerClose(detached, cancel)();
  const first = queue.run({ signal: running }, signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  const second = queue.run({ signal: queued }, () => assert.fail('cancelled work started'));
  assert.equal(queue.waiting, 1);
  send(id, VIEWER_AI_CLOSE);
  onViewerClose(detached, cancel);
  send(id, VIEWER_AI_CLOSE);
  assert.equal(stopped, 2);
  assert.equal(connection.signal.aborted, false);
  assert.equal(queue.waiting, 0);
  await Promise.all([first, second].map(work => assert.rejects(work, { name: 'AbortError' })));
  assert.ok(queue.idle);
});

test('page OCR can cache the result after disconnect, including a narration lookahead', async () => {
  for (const forSpeech of [false, true]) {
    const gate = Promise.withResolvers();
    let cached = false;
    const router = createOcrRouter({
      async recognizePage(_folder, _name, _index, _progress, _write, _refresh, signal) {
        await gate.promise;
        signal?.throwIfAborted();
        cached = true;
        return { text: 'retained' };
      },
    });
    const route = router.stack.find(item => item.route?.path === '/page' && item.route.methods.post);
    const req = { body: { folder: 'a', filename: 'book.pdf', pageIndex: 1, forSpeech }, accepts: () => 'json' };
    const res = new EventEmitter();
    const done = route.route.stack[0].handle(req, res);
    res.destroyed = true;
    res.emit('close');
    gate.resolve();
    await done;
    assert.ok(cached);
  }
});
