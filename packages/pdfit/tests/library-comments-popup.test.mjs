import assert from 'node:assert/strict';
import test from 'node:test';
import { libraryCommentsModel as library, bookCommentsModel as card, viewerBookCommentsModel as viewer } from '../dist/front/components/book-comments/model.js';
import { LIBRARY_BOARD, LIBRARY_COMMENTS_PATH } from '../dist/common/protocol/book-comments/index.js';

const book = { folder: 'shelf', filename: 'test.pdf' };
const settle = () => new Promise(resolve => setImmediate(resolve));

test('a book card can open and close while the library popup keeps its draft and save target', async t => {
  const originalChannel = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = undefined;
  globalThis.window = new EventTarget();
  const writes = [];
  const opened = [];
  const unsubscribe = library.subscribe(() => opened.push(library.library));
  t.after(() => {
    unsubscribe();
    library.close();
    card.close();
    delete globalThis.window;
    globalThis.BroadcastChannel = originalChannel;
  });
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init?.method === 'POST') {
      const data = JSON.parse(init.body);
      writes.push({ url, data });
      const stamp = '2026-12-29T05:00:00Z';
      return Response.json({ id: new URL(url, 'http://localhost').searchParams.get('id'),
        body: data.body, createdAt: stamp, updatedAt: stamp });
    }
    if (url.startsWith(LIBRARY_COMMENTS_PATH)) reads++;
    return Response.json({ page: 1, total: 0, comments: [] });
  });
  assert.notEqual(library, viewer);
  library.open(LIBRARY_BOARD);
  await settle();
  assert.equal(opened.at(-1), true);
  library.setMode('create');
  library.setDraftBook(book);
  card.open(book, undefined, undefined, 'rev');
  await settle();
  card.setMode('create');
  card.close();
  assert.equal(library.library, true);
  assert.equal(library.mode, 'create');
  assert.equal(library.draftBook, book);
  window.dispatchEvent(new Event('library-comments-changed'));
  assert.equal(reads, 1);
  await library.save('library draft', '2');
  await settle();
  assert.equal(library.error, null);
  assert.equal(writes.length, 1);
  assert.ok(writes[0].url.startsWith(LIBRARY_COMMENTS_PATH + '?board=library&'));
  assert.deepEqual(writes[0].data.referenceBook, book);
  assert.deepEqual(writes[0].data.referencePages, [2]);
  assert.equal(reads, 2);
  window.dispatchEvent(new Event('library-comments-changed'));
  await settle();
  assert.equal(reads, 3);
  library.close();
  assert.equal(opened.at(-1), false);
  window.dispatchEvent(new Event('library-comments-changed'));
  assert.equal(reads, 3);
});
