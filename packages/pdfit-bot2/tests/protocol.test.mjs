import test from 'node:test';
import { pollAttempt } from '../dist/front/pollAttempt.js';
import { clipboardImages, readImage } from '../dist/front/attachments/clipboard.js';
import { Conversation } from '../dist/front/model/Conversation.js';
import { parseBot2Session } from '../dist/common/protocol/bot2/index.js';
import assert from 'node:assert/strict';
import { compactBot2Context, summarizeBot2Outline, parseBot2Start, parseBot2ReceiptRequest, parseBot2Step } from '../dist/common/protocol/bot2/index.js';

test('an unresponsive progress poll can be retried without aborting the turn or swallowing cancellation', async () => {
  const turn = new AbortController();
  const hung = signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  await assert.rejects(pollAttempt(turn.signal, hung, 5), TypeError);
  assert.equal(turn.signal.aborted, false);
  assert.equal(await pollAttempt(turn.signal, async () => 'reconnected'), 'reconnected');
  const pending = pollAttempt(turn.signal, hung);
  turn.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(pollAttempt(turn.signal, hung), { name: 'AbortError' });
});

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

test('clipboard supports item-only images, keeps file order and ignores text and duplicate item lists', async () => {
  const file = new File(['png'], 'screen.png', { type: 'image/png' });
  const next = new File(['jpg'], 'second.jpg', { type: 'image/jpeg' });
  const text = { kind: 'string', type: 'text/plain' };
  const item = { kind: 'file', type: file.type, getAsFile: () => file };
  assert.deepEqual(clipboardImages({ files: [], items: [text] }), []);
  assert.deepEqual(clipboardImages({ files: [], items: [text, item] }), [file]);
  assert.deepEqual(clipboardImages({ files: [file, next], items: [item] }), [file, next]);
  await assert.rejects(readImage(new File(['x'], 'x.svg', { type: 'image/svg+xml' }), true, 'unsupported'), /unsupported/);
  const model = new Conversation();
  const events = [];
  const done = new Promise(resolve => model.readingFiles.subscribe(() => {
    if (!model.readingFiles.value) resolve();
  }));
  model.enqueueFiles(async () => { await Promise.resolve(); events.push(1); }, assert.fail);
  model.enqueueFiles(async () => { throw new Error('bad'); }, message => events.push(message));
  model.enqueueFiles(async () => { events.push(2); }, assert.fail);
  assert.ok(model.readingFiles.value);
  await done;
  assert.deepEqual(events, [1, 'bad', 2]);
});

test('saved attachments accept only local asset IDs and PDF metadata, including legacy turns without attachments', () => {
  const turn = { id: turnId, status: 'complete', question: 'look', answer: 'yes', steps: [], artifacts: [] };
  const session = { id: tabId, title: 'test', updatedAt: '', turns: [turn] };
  assert.ok(parseBot2Session(session));
  turn.images = [{ id: tabId, name: 'a.png' }];
  turn.uploads = [{ name: 'a.pdf', size: 1234 }];
  const model = new Conversation();
  model.accept(parseBot2Session(session));
  assert.deepEqual(model.selection.value.transcript.rows.value[0].value.images, turn.images);
  turn.uploads[0].name = '../bad.pdf';
  assert.equal(parseBot2Session(session), null);
  turn.uploads = [];
  turn.images[0].id = 'https://example.org/foreign.png';
  assert.equal(parseBot2Session(session), null);
});
