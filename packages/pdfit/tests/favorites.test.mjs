// 빌드 산출물 기준: `npm run build --workspace=@pdfit/pdfit` 후 `node --test tests/favorites.test.mjs`.
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import express from 'express';
import pg from 'pg';
import { FAVORITES_API_PATH, favoriteBookApiPath } from '../dist/common/protocol/favorites/index.js';
import { createFavoritesRouter as exportedFavoritesRouter } from '../dist/server/api/favorites/index.js';
import { createPdfitMetadataRouterMounts } from '../dist/server/bootstrap/index.js';
import { createFavoritesRouter } from '../dist/server/routes/favorites.js';
import { PostgresMetadataStore } from '../dist/server/postgres/index.js';

async function withServer(store, bus, run) {
  const app = express();
  app.use('/api/favorites', createFavoritesRouter(store, bus));
  const server = app.listen(0); await once(server, 'listening');
  try { await run(`http://127.0.0.1:${server.address().port}/api/favorites`); }
  finally { server.close(); await once(server, 'close'); }
}

test('favorites routes read and write the store and announce a change', async () => {
  const calls = [];
  const book = {
    folder: 'A', filename: 'x.pdf', size: 1, modified_at: '', tags: ['t'], clipCount: 3, clipCountRevision: 8,
  };
  const store = {
    listFavoriteKeys: async () => [{ folder: 'A', filename: 'x.pdf' }],
    listFavoriteBooks: async () => [book],
    setFavorite: async (folder, filename, favorite) => { calls.push([folder, filename, favorite]); return favorite; },
  };
  const bus = new EventEmitter();
  const events = [];
  bus.on('change', (event) => events.push(event));
  await withServer(store, bus, async (base) => {
    assert.equal(FAVORITES_API_PATH, '/api/favorites');
    const keys = await fetch(base);
    assert.equal(keys.status, 200);
    assert.deepEqual(await keys.json(), [{ folder: 'A', filename: 'x.pdf' }]);
    const books = await fetch(`${base}/books`);
    assert.equal(books.status, 200);
    assert.deepEqual(await books.json(), [book]);

    const encodedFolder = '%EC%9D%B4%EB%B6%81%2F%ED%95%98%EC%9C%84';
    const encodedFilename = '%EC%B1%85%20%EC%A0%9C%EB%AA%A9.pdf';
    const bookPath = favoriteBookApiPath('이북/하위', '책 제목.pdf');
    assert.equal(bookPath, `/api/favorites/${encodedFolder}/${encodedFilename}`);
    const url = new URL(bookPath, base);
    const put = await fetch(url, { method: 'PUT' });
    assert.equal(put.status, 200);
    assert.deepEqual(await put.json(), { ok: true, favorite: true });
    const remove = await fetch(url, { method: 'DELETE' });
    assert.equal(remove.status, 200);
    assert.deepEqual(await remove.json(), { ok: true, favorite: false });
  });
  assert.deepEqual(calls, [['이북/하위', '책 제목.pdf', true], ['이북/하위', '책 제목.pdf', false]]);
  assert.deepEqual(events, ['favorites-changed', 'favorites-changed']);
});

test('favorites routes report 501 for stores without favorites', async () => {
  await withServer({}, undefined, async (base) => {
    for (const [path, method] of [['', 'GET'], ['/books', 'GET'], ['/A/x.pdf', 'PUT'], ['/A/x.pdf', 'DELETE']]) {
      const response = await fetch(base + path, { method });
      assert.equal(response.status, 501);
      assert.deepEqual(await response.json(), { error: 'Favorites are not available for this library.' });
    }
  });
});

test('the shared metadata mounts resolve favorites for each request', async () => {
  const calls = [];
  const book = (folder) => ({ folder, filename: 'x.pdf', size: 1, modified_at: '', tags: [] });
  const store = (name) => ({
    async listFavoriteKeys() {
      calls.push([name, 'keys']);
      return [{ folder: name, filename: 'x.pdf' }];
    },
    async listFavoriteBooks() {
      calls.push([name, 'books']);
      return [book(name)];
    },
    async setFavorite(folder, filename, favorite) {
      calls.push([name, 'set', folder, filename, favorite]);
      return favorite;
    },
  });
  const stores = new Map([['A', store('A')], ['B', store('B')], ['unsupported', {}]]);
  const bothKeyRequests = Promise.withResolvers();
  let remainingKeyRequests = 2;
  const bus = new EventEmitter();
  bus.on('change', (event) => calls.push(['event', event]));
  const mounts = createPdfitMetadataRouterMounts(async (request) => {
    const name = request.get('X-Test-Store');
    if (request.path === '/' && remainingKeyRequests > 0) {
      remainingKeyRequests -= 1;
      if (remainingKeyRequests === 0) bothKeyRequests.resolve();
      await bothKeyRequests.promise;
    }
    return stores.get(name);
  }, bus);
  assert.equal(exportedFavoritesRouter, createFavoritesRouter);
  assert.deepEqual(mounts.slice(1, 4).map(({ path }) => path), ['/api/tags', '/api/favorites', '/api/tag-folders']);

  const router = express.Router();
  for (const mount of mounts) router.use(mount.path.replace(/^\/api/, ''), mount.router);
  const app = express();
  app.use('/api', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/favorites`;
    const request = async (name, path = '', method = 'GET') => {
      const response = await fetch(base + path, {
        method, headers: { 'X-Test-Store': name }, signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const [keysA, keysB] = await Promise.all([request('A'), request('B')]);
    assert.equal(remainingKeyRequests, 0);
    assert.deepEqual(keysA, [{ folder: 'A', filename: 'x.pdf' }]);
    assert.deepEqual(keysB, [{ folder: 'B', filename: 'x.pdf' }]);
    assert.deepEqual(calls.splice(0).sort(), [['A', 'keys'], ['B', 'keys']]);
    assert.deepEqual(await request('B', '/Shelf/x.pdf', 'PUT'), { ok: true, favorite: true });
    assert.deepEqual(await request('B', '/books'), [book('B')]);
    assert.deepEqual(await request('A', '/Shelf/x.pdf', 'DELETE'), { ok: true, favorite: false });
    assert.deepEqual(calls, [
      ['B', 'set', 'Shelf', 'x.pdf', true],
      ['event', 'favorites-changed'],
      ['B', 'books'],
      ['A', 'set', 'Shelf', 'x.pdf', false],
      ['event', 'favorites-changed'],
    ]);
    const unsupported = await fetch(base, { headers: { 'X-Test-Store': 'unsupported' }, signal: AbortSignal.timeout(5000) });
    assert.equal(unsupported.status, 501);
    assert.deepEqual(await unsupported.json(), { error: 'Favorites are not available for this library.' });
    assert.equal(calls.filter(([name]) => name === 'event').length, 2);
  } finally {
    bothKeyRequests.resolve();
    server.close();
    await once(server, 'close');
  }
});

// 실제 PostgreSQL: DB(`books`)만으로 동작하고, 파일 점검이 부르는 purge가 즐겨찾기를 지우는지 본다.
// 사용: PDFIT_TEST_DATABASE_URL=postgres://... node --test tests/favorites.test.mjs
test('PostgresMetadataStore favorites follow the books table and purges', { skip: !process.env.PDFIT_TEST_DATABASE_URL }, async () => {
  const connectionString = process.env.PDFIT_TEST_DATABASE_URL;
  const schema = `favorites_${process.pid}`;
  const admin = new pg.Pool({ connectionString });
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
    try {
      const store = new PostgresMetadataStore(pool, '.');
      await store.ensureSchema();
      await store.syncBooks([
        { folder: 'Dev', filename: 'a.pdf', size: 1, modified_at: 'a' },
        { folder: 'Dev', filename: 'b.pdf', size: 2, modified_at: 'b' },
        { folder: 'Etc', filename: 'c.pdf', size: 3, modified_at: 'c' },
      ]);
      const keys = async () => (await store.listFavoriteKeys()).map((row) => `${row.folder}/${row.filename}`).sort();

      assert.deepEqual(await keys(), []);
      assert.equal(await store.setFavorite('Dev', 'a.pdf', true), true);
      assert.equal(await store.setFavorite('Dev', 'a.pdf', true), true, '이미 켜진 책을 다시 켜도 그대로 켜져 있다');
      assert.equal(await store.setFavorite('Etc', 'c.pdf', true), true);
      assert.equal(await store.setFavorite('Dev', 'ghost.pdf', true), false, 'books에 없는 책은 켜지지 않는다');
      assert.deepEqual(await keys(), ['Dev/a.pdf', 'Etc/c.pdf']);

      const olderFavoriteAt = '2001-01-01T00:00:00.000Z';
      const newerFavoriteAt = '2002-01-01T00:00:00.000Z';
      await pool.query(`
        UPDATE book_favorites AS favorite SET created_at = fixture.created_at
        FROM (VALUES ('Dev', 'a.pdf', $1::timestamptz), ('Etc', 'c.pdf', $2::timestamptz))
          AS fixture(folder, filename, created_at)
        WHERE (favorite.folder, favorite.filename) = (fixture.folder, fixture.filename)
      `, [olderFavoriteAt, newerFavoriteAt]);
      assert.equal(await store.setFavorite('Dev', 'a.pdf', true), true);
      const { rows: [olderFavorite] } = await pool.query(
        'SELECT created_at FROM book_favorites WHERE folder = $1 AND filename = $2', ['Dev', 'a.pdf'],
      );
      assert.equal(olderFavorite.created_at.toISOString(), olderFavoriteAt);
      const newestFirst = [{ folder: 'Etc', filename: 'c.pdf' }, { folder: 'Dev', filename: 'a.pdf' }];
      assert.deepEqual(await store.listFavoriteKeys(), newestFirst);

      await store.addTag('Dev', 'a.pdf', '자바');
      const books = await store.listFavoriteBooks();
      assert.deepEqual(books.map(({ folder, filename }) => ({ folder, filename })), newestFirst);
      assert.deepEqual(books.map((book) => [book.folder, book.filename]).sort(), [['Dev', 'a.pdf'], ['Etc', 'c.pdf']]);
      assert.deepEqual(books.find((book) => book.filename === 'a.pdf').tags, ['자바']);

      // 목록 새로고침(syncBooks)은 비파괴적이라 즐겨찾기를 건드리지 않는다.
      await store.syncBooks([{ folder: 'Dev', filename: 'a.pdf', size: 9, modified_at: 'z' }]);
      assert.deepEqual(await keys(), ['Dev/a.pdf', 'Etc/c.pdf']);

      // DB 기준: books에서 사라진 책은 purge 전에도 목록에 나오지 않는다(파일 시스템은 보지 않는다).
      await pool.query('DELETE FROM books WHERE folder = $1 AND filename = $2', ['Etc', 'c.pdf']);
      assert.deepEqual(await keys(), ['Dev/a.pdf']);
      // 파일 점검(감시기·삭제·이동)의 purge가 행 자체를 지운다.
      await store.purgeFile('Etc', 'c.pdf');
      assert.equal((await pool.query('SELECT 1 FROM book_favorites WHERE folder = $1', ['Etc'])).rows.length, 0);

      await store.setFavorite('Dev', 'b.pdf', true);
      await store.purgeFile('Dev', 'a.pdf');
      assert.deepEqual(await keys(), ['Dev/b.pdf']);
      await store.purgeFolder('Dev');
      assert.deepEqual(await keys(), []);
      assert.equal((await pool.query('SELECT 1 FROM book_favorites')).rows.length, 0);

      await store.syncBooks([{ folder: 'Dev', filename: 'a.pdf', size: 1, modified_at: 'a' }]);
      await store.setFavorite('Dev', 'a.pdf', true);
      assert.equal(await store.setFavorite('Dev', 'a.pdf', false), false);
      assert.deepEqual(await keys(), []);

      await store.setFavorite('Dev', 'a.pdf', true);
      await store.relocateBook('Dev', 'a.pdf', 'Moved', {
        name: 'renamed.pdf', size: 1, modifiedAt: '2026-12-06T00:00:00.000Z',
      });
      const movedKey = [{ folder: 'Moved', filename: 'renamed.pdf' }];
      assert.deepEqual(await store.listFavoriteKeys(), movedKey);
      assert.deepEqual((await store.listFavoriteBooks()).map(({ folder, filename }) => ({ folder, filename })), movedKey);
    } finally {
      await pool.end();
    }
  } finally {
    try {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await admin.end();
    }
  }
});
