import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { createLibraryVolumeGuard, LibraryOfflineError } from '../dist/server/services/libraryVolume.js';
import { createFilesystemService } from '../dist/server/services/filesystem.js';
import { createFoldersRouter } from '../dist/server/routes/folders.js';

async function library(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pdfit-folder-delete-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'AI', 'cs320z'), { recursive: true });
  return { root, target: path.join(root, 'AI', 'cs320z') };
}
const gone = (target) => fs.stat(target).then(() => false, (error) => error.code === 'ENOENT');

async function remove(filesystem, name) {
  const purged = [];
  const app = express().use('/api/folders', createFoldersRouter(filesystem, undefined, undefined, undefined, undefined, undefined,
    { purgeFile: async () => undefined, purgeFolder: async (folder) => { purged.push(folder); } }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/folders/${encodeURIComponent(name)}`, { method: 'DELETE' });
    return { status: response.status, body: await response.json(), purged };
  } finally { server.close(); }
}

test('a delete during the cooldown waits for the volume and then succeeds', async (t) => {
  const { root, target } = await library(t);
  const guard = createLibraryVolumeGuard({ timeoutMs: 20, cooldownMs: 1_200 });
  await assert.rejects(guard.run(() => new Promise(() => undefined)), LibraryOfflineError);
  const result = await remove(createFilesystemService(root, 'Library', guard), 'AI/cs320z');
  assert.deepEqual(result, { status: 200, body: { ok: true }, purged: ['AI/cs320z'] });
  assert.equal(await gone(target), true);
});

test('a removal slower than the ordinary limit neither fails nor marks the volume offline', async (t) => {
  const { root, target } = await library(t);
  const rm = fs.rm;
  t.mock.method(fs, 'rm', async (...args) => {
    if (args[0] === target) await new Promise((resolve) => setTimeout(resolve, 900));
    return rm(...args);
  });
  const guard = createLibraryVolumeGuard({ timeoutMs: 400 });
  const result = await remove(createFilesystemService(root, 'Library', guard), 'AI/cs320z');
  assert.equal(result.status, 200);
  assert.equal(guard.isOffline(), false);
  assert.equal(await gone(target), true);
});

test('a folder whose directory is already gone is cleared from the index', async (t) => {
  const { root, target } = await library(t);
  await fs.rm(target, { recursive: true });
  const result = await remove(createFilesystemService(root, 'Library'), 'AI/cs320z');
  assert.deepEqual(result, { status: 200, body: { ok: true }, purged: ['AI/cs320z'] });
});

test('a missing library root keeps the index', async (t) => {
  const { root } = await library(t);
  const result = await remove(createFilesystemService(path.join(root, 'unmounted'), 'Library'), 'AI/cs320z');
  assert.equal(result.status, 400);
  assert.deepEqual(result.purged, []);
});

test('a volume that never answers ends at the deadline with the folder and index intact', async (t) => {
  const { root, target } = await library(t);
  const guard = createLibraryVolumeGuard({ timeoutMs: 20, cooldownMs: 60_000 });
  await assert.rejects(guard.run(() => new Promise(() => undefined)), LibraryOfflineError);
  const filesystem = createFilesystemService(root, 'Library', guard);
  const remaining = filesystem.deleteFolder;
  filesystem.deleteFolder = (name) => remaining(name, 1_500);
  const result = await remove(filesystem, 'AI/cs320z');
  assert.equal(result.status, 503);
  assert.equal(result.body.code, 'LIBRARY_OFFLINE');
  assert.deepEqual(result.purged, []);
  assert.equal(await gone(target), false);
});
