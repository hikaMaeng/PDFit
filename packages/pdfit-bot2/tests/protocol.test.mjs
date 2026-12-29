import test from 'node:test';
import assert from 'node:assert/strict';
import { compactBot2Context, summarizeBot2Outline, parseBot2Start, parseBot2ReceiptRequest, parseBot2Step } from '../dist/common/protocol/bot2/index.js';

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

test('a large unlinked outline is summarized once and may be paged to its final row', () => {
  const entries = Array.from({ length: 5000 }, (_, i) => ({ key: String(i), title: `Chapter ${i}`, page: i === 0 ? 1 : null, depth: 0 }));
  const raw = { status: 'ok', saved: false, entries };
  const summary = compactBot2Context({ ...context, outline: raw }).outline;
  assert.equal(summary.total, 5000);
  assert.equal(summary.linked, 1);
  assert.equal(summary.unlinked, 4999);
  assert.equal(summary.entries.length, 5);
  assert.deepEqual(summarizeBot2Outline(summary), summary);
  const final = summarizeBot2Outline(raw, 4990, 100);
  assert.equal(final.entries.at(-1).key, '4999');
  assert.equal(final.nextOffset, null);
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

test('interruption details explain the missing round without recommending a duplicate write', async () => {
  const { failureDetails, botText } = await import('../dist/front/messages.js');
  const turn = { id: turnId, question: '정리해서 코멘트로 만들어줘', answer: '', status: 'incomplete', artifacts: [],
    steps: [{ id: commandId, action: 'ocr.read_pages', label: '여러 쪽 OCR 조회', status: 'done' }],
    interruption: { reason: 'legacy', round: 5 } };
  const session = { id: sessionId, title: 'test', turns: [turn], updatedAt: new Date().toISOString() };
  assert.ok(parseBot2Step({ session }));
  const ko = botText('ko');
  const summary = failureDetails(turn, ko).join(' ');
  assert.match(summary, /5번째 모델 호출/);
  assert.match(summary, /여러 쪽 OCR 조회/);
  assert.match(summary, /코멘트 작성 기록이 없습니다/);
  assert.match(failureDetails(turn, botText('en')).join(' '), /model call #5/);
  turn.steps.push({ id: 'change', action: 'comments.create', label: '코멘트 작성', status: 'unknown' });
  for (const status of ['unknown', 'done', 'pending']) {
    turn.steps[1].status = status;
    const advice = failureDetails(turn, ko);
    assert.ok(!advice.includes(ko.retry) && !advice.includes(ko.noComment));
    assert.ok(advice.includes(ko.checkBeforeRetry('코멘트 작성')));
  }
  turn.interruption.round = -1;
  assert.equal(parseBot2Step({ session }), null);
  turn.interruption = { reason: 'bad' };
  assert.equal(parseBot2Step({ session }), null);
});
