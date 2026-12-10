// Input contract only; no database. Needs `npm run build:server` first.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSharedFolderJournal, setSharedFileLabel } from '../dist/server/shared-folders/index.js';

const untouched = {
  connect: () => assert.fail('connected before validating'),
  query: () => assert.fail('queried before validating'),
};
const journal = createSharedFolderJournal(untouched);

test('record rejects unsafe or ambiguous input before touching the database', async () => {
  const paths = ['', '/a', 'a/', 'a//b', '.', 'a/./b', '../a', 'a/..', 'a\\b', 'C:/a', 'a\0b', 'a\uD800',
    'x'.repeat(256), Array(6).fill('x'.repeat(200)).join('/')];
  for (const path of paths) {
    await assert.rejects(journal.record('root', 'op', [{ path, revision: '1' }]), TypeError, JSON.stringify(path));
  }
  for (const revision of ['', undefined, 1]) {
    await assert.rejects(journal.record('root', 'op', [{ path: 'a', revision }]), TypeError);
  }
  await assert.rejects(journal.record('root', 'op', [
    { path: 'a', revision: '1' }, { path: 'a', revision: null },
  ]), TypeError);
  await assert.rejects(journal.record('', 'op', []), TypeError);
  await assert.rejects(journal.record('root', '', []), TypeError);
});

test('sync and label reject unsafe scope before touching the database', async () => {
  for (const prefix of ['/', 'a/', '../a', 'a\\b']) {
    await assert.rejects(journal.sync({ pool: untouched, rootId: 'root', prefix }), TypeError, prefix);
  }
  await assert.rejects(setSharedFileLabel(untouched, 'root', '../a', 'label'), TypeError);
  await assert.rejects(setSharedFileLabel(untouched, 'root', 'a', 'x'.repeat(1025)), TypeError);
});
