import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { readerMark, readerPool, traceReader } from '../dist/server/runtime/readerTiming.js';
import { protectAccountCache } from '../dist/server/runtime/browserCache.js';

test('reader timing is per request, opt-in, success-only and excludes payloads', async t => {
  const app = express();
  const pool = readerPool({ async query() { return 'private text'; } });
  app.use(traceReader);
  app.use(async (req, res) => {
    protectAccountCache(req, res);
    await Promise.resolve();
    readerMark('session');
    readerMark('workspace');
    if (req.query.reject) return res.sendStatus(403);
    for (let i = 0; i < Number(req.query.count); i++) await pool.query('private SQL');
    res.json({ ok: true });
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const get = async (path, enabled = true) => {
    const result = await fetch('http://127.0.0.1:' + server.address().port + path, {
      headers: enabled ? { 'X-Pdfit-Measure': '1' } : {},
    });
    await result.text();
    return result.headers.get('Server-Timing');
  };
  const [ocr, index, normal, denied, unrelated, outline, lookup] = await Promise.all([
    get('/api/ocr/page?count=4'), get('/api/book-index/Folder/book?count=2'),
    get('/api/ocr/page', false), get('/api/ocr/page?reject=1'), get('/api/ocr/page/speech/script/status'),
    get('/api/outlines/A/book.pdf?count=2'), get('/api/outlines/A/book.pdf/yes24'),
  ]);
  assert.equal(lookup, null);
  for (const [header, n] of [[ocr, 4], [index, 2], [outline, 2]]) {
    assert.match(header, /^app;dur=/);
    assert.equal(header.split(', ').length, n + 5);
    assert.equal(header.includes('private'), false);
    assert.equal(header.match(/q\d+;dur=/g).length, n);
  }
  assert.deepEqual([normal, denied, unrelated], [null, null, null]);
});
