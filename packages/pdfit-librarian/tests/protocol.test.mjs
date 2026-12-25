import test from 'node:test';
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
