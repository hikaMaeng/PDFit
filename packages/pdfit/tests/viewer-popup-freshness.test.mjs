import assert from 'node:assert/strict';
import test from 'node:test';
import { BookmarkModel } from '../dist/front/model/bookmarkModel.js';
import { PageEditModel } from '../dist/front/components/page-edit/model.js';
import { viewerWindowName } from '../dist/front/viewer/openViewer.js';

test('a bookmark list cannot restore a deletion or replace a newer record received during the read', async () => {
  const model = new BookmarkModel();
  const previous = { id: 'edited', comment: 'before' };
  const updated = { id: 'edited', comment: 'after' };
  const deleted = { id: 'deleted', comment: 'remove' };
  model.replace([previous, deleted]);
  const held = Promise.withResolvers();
  const refresh = model.refresh(() => held.promise);
  model.upsert(updated);
  model.remove(deleted.id);
  held.resolve([previous, deleted]);
  await refresh;
  assert.deepEqual(model.getAll(), [updated]);
});

test('a page edit conflict reconciles the revision and lets the user reopen the editor', async (t) => {
  let revision = 'A';
  let updateAttempts = 0;
  t.mock.method(globalThis, 'fetch', (_url, init) => {
    if (init.method === 'PATCH') {
      updateAttempts += 1;
      assert.equal(init.body.get('revision'), 'A');
      revision = 'B';
      return Promise.resolve(Response.json({ code: 'conflict' }, { status: 409 }));
    }
    return Promise.resolve(Response.json({ revision }));
  });
  const model = new PageEditModel('/book');
  await model.load(new AbortController().signal);
  model.open(2, 5, 'delete');
  await model.save(model.draft, () => assert.fail('Conflict must not report a save'));
  await model.refresh();
  assert.equal(updateAttempts, 1);
  assert.equal(model.getDocumentRevision(), 'B');
  assert.equal(model.error, 'conflict');
  assert.equal(model.draft, null);
  model.open(2, 4, 'delete');
  assert.equal(model.error, null);
  assert.equal(model.draft.pageCount, 4);
});

test('a missed intermediate revision triggers a second read when another read is in progress', async (t) => {
  const held = Promise.withResolvers();
  const trailing = Promise.withResolvers();
  let reads = 0;
  t.mock.method(globalThis, 'fetch', () => {
    reads += 1;
    if (reads === 2) return held.promise;
    if (reads === 3) return trailing.promise;
    return Promise.resolve(Response.json({ revision: 'A' }));
  });
  const model = new PageEditModel('/book');
  await model.load(new AbortController().signal);
  const pending = model.refresh();
  model.accept('B', 'C');
  held.resolve(Response.json({ revision: 'A' }));
  await pending;
  assert.equal(reads, 3);
  trailing.resolve(Response.json({ revision: 'C' }));
  await model.refresh();
  assert.equal(model.getDocumentRevision(), 'C');
});

test('viewer window targets distinguish different files, Drive ids, and samples', () => {
  assert.notEqual(viewerWindowName('x--y', 'z'), viewerWindowName('x', 'y--z'));
  assert.notEqual(viewerWindowName('x', 'z', 'one'), viewerWindowName('x', 'z', 'two'));
  assert.notEqual(viewerWindowName('x', 'z', 'one'), viewerWindowName('x', 'z', 'one', true));
});
