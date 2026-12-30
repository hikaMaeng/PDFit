import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ViewerPanel } from '../dist/front/model/viewerPanel.js';
import { currentDraft, submittedPage, submittedZoom, wheelPage } from '../dist/front/components/ViewerToolbar/numberInput.js';

test('a viewer panel only wakes its own subscribers when visibility changes', () => {
  const panel = new ViewerPanel();
  const other = new ViewerPanel();
  const button = [];
  const content = [];
  const stop = panel.subscribe(() => button.push(panel.isOpen()));
  panel.subscribe(() => content.push(panel.isOpen()));
  other.subscribe(() => assert.fail('other panel notified'));
  const { open, close } = panel;
  close();
  open();
  open();
  assert.equal(other.isOpen(), false);
  stop();
  close();
  close();
  assert.deepEqual(button, [true]);
  assert.deepEqual(content, [true, false]);
});

test('committed page or scale changes cancel stale drafts without mirroring the displayed value', () => {
  for (const base of ['41', '110']) {
    const draft = { base, text: '' };
    assert.equal(currentDraft(base, draft), draft);
    assert.equal(currentDraft(base, draft).text, '');
    const reset = currentDraft('42', draft);
    assert.equal(reset, null);
    assert.equal(currentDraft(base, reset), null);
  }
});

test('page submission distinguishes explicit navigation from blur during startup', () => {
  assert.equal(submittedPage('', true), null);
  assert.equal(submittedPage('2', false, 2), null);
  assert.equal(submittedPage('2', true, 2), 2);
  assert.equal(submittedPage('41', false, 2), 41);
  assert.equal(submittedPage('41', false), 41);
});

test('zoom submission preserves fractions and ignores empty or unchanged text', () => {
  assert.equal(submittedZoom('', '100'), null);
  assert.equal(submittedZoom('100', '100'), null);
  assert.equal(submittedZoom('112.5', '100'), 1.125);
});

test('a wheel step uses the typed page or falls back to the displayed page and stops at both ends', () => {
  assert.equal(wheelPage('68', 68, 132, undefined, { deltaY: -120 }), 69);
  assert.equal(wheelPage('68', 68, 132, undefined, { deltaY: 100 }), 67);
  assert.equal(wheelPage('87', 68, 132, undefined, { deltaY: -1 }), 88);
  for (const text of ['', 'a', '0', '999']) assert.equal(wheelPage(text, 68, 132, undefined, { deltaY: 1 }), 67);
  assert.equal(wheelPage('1', 1, 132, undefined, { deltaY: 1 }), 1);
  assert.equal(wheelPage('132', 132, 132, undefined, { deltaY: -1 }), 132);
  assert.equal(wheelPage('1', 1, 0, undefined, { deltaY: 1 }), null);
});

test('wheel steps follow the spread pairing and leave modified and horizontal scrolling alone', () => {
  assert.equal(wheelPage('1', 1, 8, true, { deltaY: -1 }), 2);
  assert.equal(wheelPage('2', 2, 8, true, { deltaY: 1 }), 1);
  assert.equal(wheelPage('1', 1, 8, false, { deltaY: -1 }), 3);
  assert.equal(wheelPage('7', 7, 8, false, { deltaY: -1 }), 7);
  for (const keys of [{ deltaY: 0 }, { deltaX: -10 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
    assert.equal(wheelPage('3', 3, 8, false, { deltaY: 1, ...keys }), null);
  }
});
