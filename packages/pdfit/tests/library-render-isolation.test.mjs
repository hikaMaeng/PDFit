import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folderResults, LibraryControl, UploadProgress } from '../dist/front/model/libraryControls.js';

test('folder search preserves the row snapshot until the matching books change', () => {
  const files = [{ name: 'First.pdf', driveFileId: '1' }, { name: 'Second.pdf' }];
  const query = new LibraryControl('');
  const results = folderResults(query, files, { 1: ['Café'], 'Second.pdf': ['Code'] });
  query.set('PDF');
  assert.equal(results.read(), files);
  query.set('fir');
  const first = results.read();
  assert.deepEqual(first, [files[0]]);
  query.set('  CAFE\u0301  FIRST ');
  assert.equal(results.read(), first);
  query.set('code');
  assert.deepEqual(results.read(), [files[1]]);
  query.set('missing');
  assert.equal(results.hasRows(), false);
  const empty = results.read();
  query.set('missing more');
  assert.equal(results.read(), empty);
  const updated = folderResults(query, files, { 1: ['missing more'] });
  assert.deepEqual(updated.read(), first);
  results.clear();
  assert.equal(results.read(), files);
});

test('sidebar disclosures and upload progress notify independently and skip repeated values', () => {
  const folders = new LibraryControl(true);
  const tags = new LibraryControl(true);
  const progress = new UploadProgress();
  const updates = [];
  const detach = folders.subscribe(() => updates.push('folders'));
  tags.subscribe(() => updates.push('tags'));
  progress.percent.subscribe(() => updates.push('percent'));
  progress.phase.subscribe(() => updates.push('phase'));
  folders.update(open => !open);
  folders.set(false);
  assert.deepEqual(updates, ['folders']);
  detach();
  folders.set(true);
  progress.percent.set(20);
  progress.percent.set(20);
  progress.phase.set('indexing');
  assert.deepEqual(updates, ['folders', 'percent', 'phase']);
});
