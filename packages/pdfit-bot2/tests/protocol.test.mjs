import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBot2Start, parseBot2ReceiptRequest, parseBot2Step } from '../dist/common/protocol/bot2/index.js';

const tabId = 'a0000000-0000-4000-8000-000000000001';
const turnId = 'a0000000-0000-4000-8000-000000000002';
const commandId = 'a0000000-0000-4000-8000-000000000003';
const sessionId = 'a0000000-0000-4000-8000-000000000004';
const context = { tabId, surface: 'viewer', book: { folder: 'books', filename: 'fixture.pdf' },
  page: 1, pageCount: 400, revision: 'r1', outline: { status: 'ok', saved: false, entries: [{ key: '1', title: 'Chapter', page: null, depth: 0 }] } };

test('an effective outline with an unlinked heading survives the Bot2 question protocol', () => {
  const input = { turnId, question: 'Link this heading', context };
  assert.deepEqual(parseBot2Start(input), input);
  assert.equal(parseBot2Start({ ...input, context: { ...context, tabId: 'bad' } }), null);
  assert.equal(parseBot2Start({ ...input, context: { ...context, page: 0 } }), null);
});

test('PDF upload attachments send file metadata and keep binary content out of the model request', () => {
  const input = { turnId, question: 'Upload to books', context, uploads: [{ name: 'fixture.pdf', size: 1024 }] };
  assert.deepEqual(parseBot2Start(input), input);
  assert.equal(parseBot2Start({ ...input, uploads: [{ name: '../other.pdf', size: 1024 }] }), null);
  const parsed = parseBot2Start({ ...input, uploads: [{ ...input.uploads[0], binary: 'fixture content' }] });
  assert.deepEqual(parsed.uploads, input.uploads);
});

test('a pending or uncertain tool result remains explicit in the Bot2 receipt', () => {
  for (const status of ['done', 'failed', 'pending', 'unknown']) {
    const input = { context, receipt: { commandId, status, data: { jobId: 'job' } } };
    assert.deepEqual(parseBot2ReceiptRequest(input), input);
  }
  assert.equal(parseBot2ReceiptRequest({ context, receipt: { commandId, status: 'success' } }), null);
});

test('a Bot2 step requires valid independent session and command identities', () => {
  const session = { id: sessionId, title: 'Fixture', turns: [], updatedAt: new Date().toISOString() };
  const command = { id: commandId, action: 'viewer.outline', kind: 'read', args: {}, label: 'Outline' };
  assert.deepEqual(parseBot2Step({ session, command }), { session, command });
  assert.equal(parseBot2Step({ session, command: { ...command, kind: 'execute-code' } }), null);
});
