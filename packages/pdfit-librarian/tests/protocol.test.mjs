import test from 'node:test';
import { clipboardImages, readImage } from '../dist/front/attachments/clipboard.js';
import { Conversation } from '../dist/front/model/Conversation.js';
import { parseLibrarianSession } from '../dist/common/protocol/librarian/index.js';
import assert from 'node:assert/strict';
import { bookPageLink, parseLibrarianContext, parseLibrarianReceipt, parseLibrarianStart } from '../dist/common/protocol/librarian/index.js';
import { internalHref } from '../dist/front/links.js';

const tabId = '11111111-1111-4111-8111-111111111111';
const turnId = '22222222-2222-4222-8222-222222222222';

test('the librarian accepts only the library screen and keeps nothing of a reader context', () => {
  assert.deepEqual(parseLibrarianContext({ tabId, surface: 'library', location: '/folder/AI', book: { folder: 'a' }, pageText: 'x' }),
    { tabId, surface: 'library', location: '/folder/AI' });
  assert.equal(parseLibrarianContext({ tabId, surface: 'viewer' }), null);
  assert.equal(parseLibrarianContext({ tabId: 'tab', surface: 'library' }), null);
  const start = parseLibrarianStart({ turnId, question: ' 정리해 줘 ', context: { tabId, surface: 'library' } });
  assert.equal(start.question, '정리해 줘');
  assert.equal(parseLibrarianStart({ turnId, question: '   ', context: { tabId, surface: 'library' } }), null);
});

test('a refused approval is carried on the receipt', () => {
  const receipt = { commandId: turnId, status: 'failed', message: '거절', declined: true };
  assert.deepEqual(parseLibrarianReceipt(receipt), receipt);
  assert.equal(parseLibrarianReceipt({ ...receipt, declined: 'yes' }), null);
});

test('page links of books with any name stay same-origin viewer routes that Markdown can hold', () => {
  const link = bookPageLink({ folder: '이북', filename: '자바 (3판) #1?.pdf' }, 12);
  assert.ok(internalHref(link), link);
  assert.doesNotMatch(link, /[()#\s]/);
  assert.equal(decodeURIComponent(link.split('/')[3].split('?')[0]), '자바 (3판) #1?.pdf');
  assert.equal(internalHref('//example.test/viewer/a/b'), false);
  assert.equal(internalHref('https://example.test/viewer/a/b'), false);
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
  assert.ok(parseLibrarianSession(session));
  turn.images = [{ id: tabId, name: 'a.png' }];
  turn.uploads = [{ name: 'a.pdf', size: 1234 }];
  const model = new Conversation();
  model.accept(parseLibrarianSession(session));
  assert.deepEqual(model.selection.value.transcript.rows.value[0].value.images, turn.images);
  turn.uploads[0].name = '../bad.pdf';
  assert.equal(parseLibrarianSession(session), null);
  turn.uploads = [];
  turn.images[0].id = 'https://example.org/foreign.png';
  assert.equal(parseLibrarianSession(session), null);
});
