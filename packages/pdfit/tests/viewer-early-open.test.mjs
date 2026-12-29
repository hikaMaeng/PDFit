import assert from 'node:assert/strict';
import test from 'node:test';
import { configurePdfitBrowserAccount } from '../dist/front/model/browserAccount.js';
import { openViewer, registerViewerWindow } from '../dist/front/viewer/openViewer.js';

test('launch, reuse and stale-window recovery leave document requests to the viewer', async t => {
  const saved = new Map();
  let ack, timeout, blocked = false, navigated = false;
  const popup = {
    focus() {}, postMessage() {}, location: { replace() { navigated = true; } },
  };
  globalThis.window = {
    location: { origin: 'https://test.invalid' },
    open: () => blocked ? null : popup,
    addEventListener: (_, fn) => { ack = fn; }, removeEventListener() {},
    setTimeout: fn => { timeout = fn; },
    localStorage: { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v) },
  };
  t.after(() => { delete globalThis.window; });
  const sends = t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  configurePdfitBrowserAccount('test/account');
  const book = { folder: 'A/B', filename: 'one #1.pdf' };
  assert.equal(openViewer(book), true);
  assert.equal(sends.mock.callCount(), 0);
  openViewer({ ...book, driveFileId: 'remote' });
  openViewer({ ...book, sample: true });
  blocked = true;
  assert.equal(openViewer(book), false);
  blocked = false;
  registerViewerWindow(book.folder, book.filename);
  let command;
  popup.postMessage = message => { command = message; };
  openViewer(book);
  ack({ origin: window.location.origin, data: { type: 'pdfit-viewer-command-ack', requestId: command.requestId } });
  timeout();
  assert.equal(navigated, false);
  assert.equal(sends.mock.callCount(), 0);
  openViewer(book);
  timeout();
  assert.equal(navigated, true);
  assert.equal(sends.mock.callCount(), 0);
});
