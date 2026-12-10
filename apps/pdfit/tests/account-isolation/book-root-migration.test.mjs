import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { copyVerifiedBookRootTree, migrateBookRootFiles } from '../../dist/server/runtime/bookRootMigration.js';

const OWNER = 'pdfit_a_' + 'a'.repeat(40);
const READER = 'pdfit_a_' + 'b'.repeat(40);
const FIXTURE_PREFIX = 'pdfit-book-root-fixture-';
const MANIFEST = 'book-root-files-v1.json';

async function fixture(t) {
  const home = await mkdtemp(path.join(tmpdir(), FIXTURE_PREFIX));
  t.after(async () => {
    assert.ok(path.basename(home).startsWith(FIXTURE_PREFIX));
    await rm(home, { recursive: true, force: true });
  });
  const booksRoot = path.join(home, 'mounted');
  const stateDirectory = path.join(home, 'control');
  const legacyOwner = path.join(home, 'legacy-owner');
  const legacyReader = path.join(home, 'legacy-reader');
  await Promise.all([booksRoot, stateDirectory, legacyOwner, legacyReader].map((name) => mkdir(name)));
  return {
    booksRoot,
    stateDirectory,
    accounts: [
      { directory: OWNER, legacyBooks: legacyOwner },
      { directory: READER, legacyBooks: legacyReader },
    ],
    legacyOwnerDirectory: OWNER,
  };
}

test('reparents a shared library and resumes a partly published private copy', async (t) => {
  const options = await fixture(t);
  const { booksRoot, stateDirectory } = options;
  const ownerRoot = path.join(booksRoot, OWNER);
  const readerRoot = path.join(booksRoot, READER);
  const readerSource = options.accounts[1].legacyBooks;
  const file = '책.pdf';
  await mkdir(path.join(booksRoot, 'empty'));
  await mkdir(path.join(booksRoot, '분류', '하위'), { recursive: true });
  await writeFile(path.join(booksRoot, '분류', '하위', file), 'OWNER');
  await writeFile(path.join(booksRoot, '.catalog'), 'shelf data');
  await writeFile(path.join(readerSource, file), 'READER');
  const mtime = new Date('2021-03-04T12:00:00.000Z');
  await utimes(path.join(readerSource, file), mtime, mtime);

  await migrateBookRootFiles(options);
  assert.deepEqual((await readdir(booksRoot)).sort(), [OWNER, READER]);
  assert.deepEqual(await readdir(path.join(ownerRoot, 'empty')), []);
  assert.equal(await readFile(path.join(ownerRoot, '분류', '하위', file), 'utf8'), 'OWNER');
  assert.equal(await readFile(path.join(ownerRoot, '.catalog'), 'utf8'), 'shelf data');
  assert.equal(await readFile(path.join(readerRoot, file), 'utf8'), 'READER');
  assert.equal((await lstat(path.join(readerRoot, file))).mtimeMs, mtime.valueOf());
  assert.equal(await readFile(path.join(readerSource, file), 'utf8'), 'READER');

  // Leave the saved pre-activation manifest and simulate an interruption after some path operations.
  const manifest = path.join(stateDirectory, MANIFEST);
  const plan = JSON.parse(await readFile(manifest, 'utf8'));
  await writeFile(manifest, JSON.stringify({ ...plan, completed: false }));
  await rename(path.join(ownerRoot, '.catalog'), path.join(booksRoot, '.catalog'));
  await unlink(path.join(readerRoot, file));
  await writeFile(path.join(booksRoot, '.pdfit-book-root-copy-' + READER), 'partial staging bytes');
  await migrateBookRootFiles(options);
  assert.deepEqual((await readdir(booksRoot)).sort(), [OWNER, READER]);
  assert.equal(await readFile(path.join(ownerRoot, '.catalog'), 'utf8'), 'shelf data');
  assert.equal(await readFile(path.join(readerRoot, file), 'utf8'), 'READER');
  assert.equal((JSON.parse(await readFile(manifest, 'utf8'))).completed, true);

  await writeFile(path.join(readerRoot, 'new.pdf'), 'after cutover');
  await migrateBookRootFiles(options);
  assert.equal(await readFile(path.join(readerRoot, 'new.pdf'), 'utf8'), 'after cutover');
});

test('live path collisions halt before any owner file is moved', async (t) => {
  const options = await fixture(t);
  const { booksRoot, stateDirectory } = options;
  await writeFile(path.join(booksRoot, 'Same.pdf'), 'NAS');
  await writeFile(path.join(options.accounts[0].legacyBooks, 'same.pdf'), 'private');
  await assert.rejects(migrateBookRootFiles(options), /Conflicting shared and private books/);
  assert.equal(await readFile(path.join(booksRoot, 'Same.pdf'), 'utf8'), 'NAS');
  assert.deepEqual(await readdir(stateDirectory), []);
});

test('linked destinations cannot redirect the migration outside the volume', async (t) => {
  const options = await fixture(t);
  const outside = path.join(path.dirname(options.booksRoot), 'outside');
  await mkdir(outside);
  await symlink(outside, path.join(options.booksRoot, OWNER), 'junction');
  await writeFile(path.join(options.booksRoot, 'book.pdf'), 'NAS');
  await assert.rejects(migrateBookRootFiles(options), /Unsafe book-root directory/);
  assert.deepEqual(await readdir(outside), []);
  assert.equal(await readFile(path.join(options.booksRoot, 'book.pdf'), 'utf8'), 'NAS');
});

test('ownerless installations leave unassigned root files alone', async (t) => {
  const options = await fixture(t);
  delete options.legacyOwnerDirectory;
  await writeFile(path.join(options.booksRoot, 'unassigned.pdf'), 'unassigned');
  await migrateBookRootFiles(options);
  assert.equal(await readFile(path.join(options.booksRoot, 'unassigned.pdf'), 'utf8'), 'unassigned');
  assert.deepEqual(await readdir(path.join(options.booksRoot, READER)), []);
});

test('asset copies retain the source and reject target collision even with matching size and mtime', async (t) => {
  const options = await fixture(t);
  const source = options.accounts[0].legacyBooks;
  const dest = path.join(options.booksRoot, 'assets');
  const file = 'thumbnail.png';
  const mtime = new Date('2021-03-04T12:00:00.000Z');
  await writeFile(path.join(source, file), 'first');
  await utimes(path.join(source, file), mtime, mtime);
  await copyVerifiedBookRootTree(source, dest);
  assert.equal(await readFile(path.join(source, file), 'utf8'), 'first');
  assert.equal(await readFile(path.join(dest, file), 'utf8'), 'first');
  await writeFile(path.join(dest, file), 'other');
  await utimes(path.join(dest, file), mtime, mtime);
  await assert.rejects(copyVerifiedBookRootTree(source, dest), /differs from its verified migration plan/);
  assert.equal(await readFile(path.join(dest, file), 'utf8'), 'other');
  assert.equal(await readFile(path.join(source, file), 'utf8'), 'first');
});
