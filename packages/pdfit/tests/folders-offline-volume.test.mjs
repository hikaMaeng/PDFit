import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import express from 'express';
import { createFoldersRouter } from '../dist/server/routes/folders.js';
import { createPdfitRemoteFoldersRouter } from '../dist/server/routes/remoteFolders.js';

// A library volume that never answers: every directory read hangs or fails.
function offlineFilesystem(behavior) {
  let reads = 0;
  return {
    reads: () => reads,
    fs: {
      booksRoot: '/offline', rootFolderName: 'Library',
      isRootFolder: (name) => name === 'Library',
      listFolderShells() { throw new Error('the request path must not read the volume synchronously'); },
      listChildFolderNames() { reads += 1; return behavior(); },
    },
  };
}

async function get(app, path, input) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const started = Date.now();
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, input);
    return { status: response.status, body: await response.json(), ms: Date.now() - started };
  } finally { server.close(); server.closeAllConnections?.(); }
}

for (const [name, behavior] of [['hangs forever', () => new Promise(() => {})], ['fails with EHOSTDOWN', () => Promise.reject(new Error('EHOSTDOWN'))]]) {
  test(`folder list comes from the database while the library volume ${name}`, async () => {
    const { fs, reads } = offlineFilesystem(behavior);
    const router = createFoldersRouter(
      fs, undefined, undefined,
      async () => ({ Library: 715, AX: 4 }),
      async () => ({ AX: '#ef4444' }),
    );
    const app = express().use('/api/folders', router);
    const first = await get(app, '/api/folders');
    assert.equal(first.status, 200);
    assert.ok(first.ms < 1000, `answered in ${first.ms}ms`);
    assert.deepEqual(first.body.map((f) => [f.name, f.pdfCount, f.isRoot]), [['Library', 715, true], ['AX', 4, false]]);
    assert.equal(first.body[1].color, '#ef4444');
    const second = await get(app, '/api/folders');
    assert.equal(second.status, 200);
    assert.equal(reads(), 1, 'a hung or failed volume read is not repeated on every request');
  });
}

test('folders that exist only on disk are added once the volume answers', async () => {
  const { fs } = offlineFilesystem(async () => ['Empty']);
  const router = createFoldersRouter(fs, undefined, undefined, async () => ({ Library: 1 }), async () => ({}));
  const app = express().use('/api/folders', router);
  await get(app, '/api/folders');
  await new Promise((resolve) => setTimeout(resolve, 20));
  const { body } = await get(app, '/api/folders');
  assert.deepEqual(body.map((f) => f.name), ['Library', 'Empty']);
});

function create(app, name) {
  return get(app, '/api/folders', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
  });
}

test('confirmed folder mutations survive an older disk read', async () => {
  const { promise: diskRead, resolve: finishDiskRead } = Promise.withResolvers();
  const { fs } = offlineFilesystem(() => diskRead);
  const events = [];
  fs.createFolder = async () => {};
  fs.renameFolder = async () => {};
  fs.deleteFolder = async () => {};
  const app = express().use(express.json()).use('/api/folders', createFoldersRouter(
    fs, undefined, undefined, async () => ({ Library: 1 }), undefined, undefined, undefined, undefined,
    (event) => events.push(event),
  ));

  await get(app, '/api/folders');
  const created = await create(app, '  New? 폴더  ');
  assert.equal(created.status, 200);
  assert.equal(created.body.name, 'New_ 폴더');
  assert.equal(created.body.pdfCount, 0);
  assert.deepEqual(events, ['folders-changed']);
  assert.deepEqual((await get(app, '/api/folders')).body.map(({ name }) => name), ['Library', 'New_ 폴더']);

  const renamed = await get(app, '/api/folders/New_%20%ED%8F%B4%EB%8D%94', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ newName: 'Renamed' }),
  });
  assert.equal(renamed.status, 200);
  assert.equal((await create(app, 'Deleted')).status, 200);
  assert.equal((await get(app, '/api/folders/Deleted', { method: 'DELETE' })).status, 200);
  finishDiskRead(['New_ 폴더', 'Deleted', 'Existing']);
  const afterScan = await get(app, '/api/folders');
  assert.deepEqual(afterScan.body.map(({ name }) => name), ['Library', 'Existing', 'Renamed']);
});

test('folder creation validates input in both standalone and remote routers', async () => {
  const fixture = offlineFilesystem(async () => []);
  fixture.fs.createFolder = async () => { throw new Error('invalid input reached the filesystem'); };
  const local = express().use(express.json()).use('/api/folders', createFoldersRouter(fixture.fs));
  const received = [];
  const remote = express().use(express.json()).use('/api/folders', createPdfitRemoteFoldersRouter({
    async createFolder(_request, name) {
      received.push(name);
      return { name, driveFolderId: 'remote-id' };
    },
  }));
  for (const name of ['', '  ', '..', '.', 'a/b', 'a\\b', 'a\0b', 17, null]) {
    assert.deepEqual((await create(local, name)).body, { error: 'Invalid folder name.' });
    assert.equal((await create(remote, name)).status, 400);
  }
  assert.deepEqual(received, []);
  assert.equal((await create(remote, '  AI 100% #연구  ')).body.name, 'AI 100_ #연구');
  assert.deepEqual(received, ['AI 100_ #연구']);
});
