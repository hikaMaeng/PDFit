import assert from 'node:assert/strict';
import test from 'node:test';
import { selectTagIndex, tagFolderIndexPath, tagIndexFolderId } from '../dist/front/model/tagIndex.js';
import { tagFoldersModel } from '../dist/front/model/tagFoldersModel.js';
import { tagFoldersApi } from '../dist/front/api/tagFolders.js';

const shared = { folder: 'Dev', filename: 'shared.pdf' };
const entries = [
  { name: 'API', books: [shared] },
  { name: 'LLM', books: [shared, { folder: 'Dev', filename: 'second.pdf' }] },
  { name: 'LLMOps', books: [shared] },
  { name: 'Empty', books: [] },
];
const folders = [
  { id: 'a', name: 'AI', tags: ['LLM', 'API', 'Empty'] },
  { id: 'b', name: 'Ops', tags: ['API', 'LLMOps'] },
  { id: 'c', name: 'None', tags: [] },
];

test('folder URL selects exact names, counts shared books per tag and preserves the full index', () => {
  const url = new URL(tagFolderIndexPath('a'), 'https://example.org');
  assert.equal(url.pathname, '/tag-index');
  const id = tagIndexFolderId(url.search);
  const ai = selectTagIndex(entries, folders, id);
  assert.deepEqual(ai.visible, entries.slice(0, 2));
  assert.equal(ai.linkTotal, 3);
  const ops = selectTagIndex(entries, folders, 'b');
  assert.deepEqual(ops.visible, [entries[0], entries[2]]);
  assert.equal(ops.linkTotal, 2);
  const all = selectTagIndex(entries, folders, tagIndexFolderId(''));
  assert.deepEqual(all.visible, entries.slice(0, 3));
  assert.equal(all.linkTotal, 4);
});

test('empty, loading, deleted and invalid folders never show unrelated cards', () => {
  for (const [list, id] of [[folders, 'c'], [[], 'a'], [folders, 'deleted'], [folders, tagIndexFolderId('?folder=')]]) {
    const result = selectTagIndex(entries, list, id);
    assert.deepEqual(result.visible, []);
    assert.equal(result.linkTotal, 0);
  }
});

test('a failed first load settles and later folder renames and membership changes update the same URL', async t => {
  const request = t.mock.method(tagFoldersApi, 'list', async () => { throw new Error('offline'); });
  assert.equal(tagFoldersModel.isPending(), true);
  await tagFoldersModel.load();
  assert.equal(tagFoldersModel.isPending(), false);
  request.mock.mockImplementation(async () => folders);
  await tagFoldersModel.load();
  const current = () => selectTagIndex(entries, tagFoldersModel.list(), 'a');
  assert.equal(current().folder.name, 'AI');
  request.mock.mockImplementation(async () => [{ ...folders[0], name: 'Research', tags: ['API'] }]);
  await tagFoldersModel.load();
  assert.equal(current().folder.name, 'Research');
  assert.deepEqual(current().visible, [entries[0]]);
});
