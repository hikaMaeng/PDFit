import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ViewerPanel } from '../dist/front/model/viewerPanel.js';
import { currentDraft, submittedPage, submittedZoom } from '../dist/front/components/ViewerToolbar/numberInput.js';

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
