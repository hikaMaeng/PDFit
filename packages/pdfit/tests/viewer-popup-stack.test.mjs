import assert from 'node:assert/strict';
import test from 'node:test';
import { ViewerPopupStack } from '../dist/front/model/viewerPopupStack.js';

test('raising a title preserves the relative order of the other floating panels', () => {
  const stack = new ViewerPopupStack();
  const panels = ['outline', 'bot', 'ocr'];
  const order = () => [...panels].sort((a, b) => stack.zIndex(a) - stack.zIndex(b));
  for (const id of panels) stack.bringToFront(id);
  assert.deepEqual(order(), panels);
  const top = stack.zIndex('ocr');
  stack.bringToFront('outline');
  assert.deepEqual(order(), ['bot', 'ocr', 'outline']);
  stack.bringToFront('bot');
  assert.deepEqual(order(), ['ocr', 'outline', 'bot']);
  const version = stack.getVersion();
  stack.bringToFront('bot');
  assert.equal(stack.getVersion(), version);
  for (let i = 0; i < 100; i++) {
    for (const id of panels) {
      stack.bringToFront(id);
      assert.equal(stack.zIndex(id), top);
    }
  }
});

test('closing and reopening a retained panel puts it above the other open panels', () => {
  const stack = new ViewerPopupStack();
  stack.bringToFront('outline');
  stack.bringToFront('ocr');
  const top = stack.zIndex('ocr');
  stack.remove('outline');
  assert.ok(stack.zIndex('ocr') < top);
  stack.bringToFront('outline');
  assert.equal(stack.zIndex('outline'), top);
  assert.ok(stack.zIndex('outline') > stack.zIndex('ocr'));
  stack.remove('outline');
  stack.bringToFront('bot');
  assert.equal(stack.zIndex('bot'), top);
});

test('partly hidden window corners stay above the library drawer and below modal dialogs', () => {
  const stack = new ViewerPopupStack();
  for (let i = 0; i < 16; i++) {
    const id = String(i);
    stack.bringToFront(id);
    assert.ok(stack.zIndex(id) > 1200);
    assert.ok(stack.zIndex(id) + 1 < 1300);
  }
});
