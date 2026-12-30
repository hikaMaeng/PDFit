
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import sharp from 'sharp';
import { startFreeDriveFixture } from './free-drive-fixture.mjs';
import { parseDriveState } from '@pdfit/pdfit/common/protocol/free-drive';

const database = process.env.FREE_DRIVE_TEST_DATABASE_URL;

test('Free mounts several folders and accounts with browser isolation and ranged downloads', { skip: !database }, async (t) => {
  const fixture = await startFreeDriveFixture(database);
  t.after(() => fixture.close());
  const url = 'http://127.0.0.1:' + fixture.port + '/api/drive';
  let cookie;
  const call = (path, options = {}, browserCookie = cookie) => fetch(url + path, {
    ...options, headers: { ...(browserCookie ? { Cookie: browserCookie } : {}), ...options.headers },
  });
  async function connect(account) {
    const start = await call('/pairings', { method: 'POST' });
    assert.equal(start.status, 201);
    cookie ??= start.headers.get('set-cookie').split(';')[0];
    const { id } = await start.json();
    const suffix = '/pairings/' + id + '/claim';
    assert.equal((await call(suffix, { method: 'POST' })).status, 202);
    assert.equal((await call(suffix, { method: 'POST' }, '')).status, 404);
    fixture.approve(id, account);
    assert.equal((await call(suffix, { method: 'POST' })).status, 204);
    const { accounts } = await (await call('')).json();
    return accounts.find(({ email }) => email === (account === 0 ? 'first@example.test' : 'second@example.test'));
  }
  const attach = (accountId, folder) => call('/mounts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId, folder }),
  });
  const first = await connect(0);
  assert.equal((await attach(first.id, 'https://drive.google.com/drive/u/0/folders/one?resourcekey=resource-key')).status, 204);
  assert.equal((await attach(first.id, 'two')).status, 204);
  assert.equal((await attach(first.id, 'one')).status, 204);
  const second = await connect(1);
  assert.equal((await attach(second.id, 'other')).status, 204);
  fixture.providerCalls.length = 0;
  const state = parseDriveState(await (await call('')).json());
  assert.deepEqual(fixture.providerCalls, [], 'sidebar reads only the saved catalog');
  assert.equal(state.accounts.length, 2);
  assert.equal(state.mounts.length, 3);
  assert.equal(state.mounts.filter((mount) => mount.name === 'Shared name').length, 2);
  assert.deepEqual((await (await call('', {}, '')).json()).mounts, []);
  assert.equal((await call('', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await attach(second.id, 'https://unexpected.test/drive/folders/other')).status, 400);

  assert.equal((await connect(0)).id, first.id, 'reconnecting keeps mounts');
  const mount = state.mounts.find(({ accountId, name }) => accountId === first.id && name === 'Shared name');
  assert.equal(mount.rootFolderId, 'one');
  assert.deepEqual(mount.folders, [
    { id: 'empty', name: 'Empty', children: [] },
    { id: 'deep', name: 'Nested', children: [{ id: 'level2', name: 'Level two' }] },
  ]);
  assert.deepEqual(state.mounts.find(({ accountId }) => accountId === second.id).folders, []);
  const prefix = '/mounts/' + mount.id;
  assert.equal((await call(prefix + '/folders', {}, '')).status, 404);
  const nested = prefix + '/folders?folder=deep';
  const listings = () => fixture.providerCalls.filter(([kind]) => kind === 'list').map(([, parent]) => parent);
  const names = async (path, options) => (await (await call(path, options)).json()).entries.map(({ name }) => name);
  fixture.providerCalls.length = 0;
  assert.deepEqual(await names(prefix + '/folders'), ['Empty', 'Nested']);
  assert.deepEqual(await names(nested), ['Level two', 'Example.pdf']);
  assert.deepEqual(await names(prefix + '/folders?folder=level2'), ['Level three']);
  fixture.addNestedPdf();
  fixture.addNestedFolder();
  assert.deepEqual(await names(nested), ['Level two', 'Example.pdf']);
  assert.deepEqual(fixture.providerCalls, [], 'indexed navigation does not use Google or the bridge');

  fixture.setIncompleteFolder('deep');
  assert.equal((await call(nested, { method: 'POST' })).status, 502);
  assert.deepEqual(await names(nested), ['Level two', 'Example.pdf'], 'an incomplete sync preserves the previous snapshot');
  fixture.setIncompleteFolder(null);
  fixture.providerCalls.length = 0;
  const synced = await (await call(nested, { method: 'POST' })).json();
  assert.equal(synced.catalogChanged, true);
  assert.deepEqual(synced.entries.map(({ name }) => name), ['Level two', 'New nested folder', 'Example.pdf', 'Newly added.pdf']);
  assert.deepEqual(listings(), ['deep', 'deep', 'level2', 'newNested', 'level3'], 'manual sync paginates only the selected subtree');
  const { mounts: refreshed } = await (await call('')).json();
  assert.deepEqual(refreshed.find(({ id }) => id === mount.id).folders[1].children.map(({ id }) => id), ['level2', 'newNested']);

  fixture.addFolder();
  fixture.providerCalls.length = 0;
  assert.deepEqual(await names(prefix + '/folders'), ['Empty', 'Nested']);
  assert.deepEqual(await names(prefix + '/folders?folder=newFolder'), ['New child.pdf']);
  assert.deepEqual(listings(), ['newFolder'], 'an index miss reads only the requested folder');
  assert.deepEqual(await names(prefix + '/folders'), ['Empty', 'Nested', 'New folder']);
  fixture.providerCalls.length = 0;
  assert.deepEqual(await names(prefix + '/folders?folder=empty'), []);
  assert.deepEqual(fixture.providerCalls, [], 'a known empty folder is an index hit');

  assert.equal((await call(prefix + '/pdf/private')).status, 404);
  assert.equal((await call(prefix + '/pdf/pdfOne', { method: 'HEAD' })).headers.get('content-length'), String(fixture.bytes.length));
  const reply = await call(prefix + '/pdf/pdfOne', { headers: { Range: 'bytes=0-4' } });
  assert.equal(reply.status, 206);
  assert.equal(reply.headers.get('content-range'), 'bytes 0-4/' + fixture.bytes.length);
  assert.equal(await reply.text(), '%PDF-');
  assert.equal((await call(prefix + '/pdf/pdfOne', { headers: { Range: 'bytes=99999-' } })).status, 416);
  const download = await call(prefix + '/pdf/pdfOne?download=1');
  assert.match(download.headers.get('content-disposition'), /^attachment; filename="Example\.pdf"$/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), fixture.bytes);
  fixture.movePdfOutside();
  fixture.providerCalls.length = 0;
  assert.equal((await call(prefix + '/pdf/pdfOne')).status, 404);
  assert.deepEqual(await names(nested), ['Level two', 'New nested folder', 'Newly added.pdf']);
  assert.deepEqual(fixture.providerCalls, [['metadata', 'pdfOne'], ['metadata', 'two']]);
  fixture.removeOnDownload('added');
  fixture.providerCalls.length = 0;
  assert.equal((await call(prefix + '/pdf/added')).status, 404);
  assert.deepEqual(await names(nested), ['Level two', 'New nested folder']);
  assert.deepEqual(listings(), [], 'an anomalous file response does not trigger a folder scan');
  assert.deepEqual(fixture.providerCalls.filter(([, target]) => target === 'added'),
    [['metadata', 'added'], ['media', 'added'], ['metadata', 'added']]);

  const legacySecret = randomBytes(32).toString('base64url');
  const legacyMount = '/mounts/' + await fixture.seedLegacyMount(legacySecret) + '/folders';
  fixture.providerCalls.length = 0;
  const legacyCookie = 'pdfit_drive_browser=' + legacySecret;
  assert.deepEqual((await (await call('', {}, legacyCookie)).json()).mounts[0].folders, []);
  assert.deepEqual(fixture.providerCalls, [], 'a sidebar read does not start a legacy import');
  const firstLegacy = await Promise.all([call(legacyMount, {}, legacyCookie), call(legacyMount + '?folder=deep', {}, legacyCookie)]);
  assert.deepEqual(firstLegacy.map((response) => response.status), [200, 200]);
  assert.ok((await Promise.all(firstLegacy.map((response) => response.json()))).some((page) => page.catalogChanged));
  assert.deepEqual(listings(), ['one', 'one', 'deep', 'deep', 'empty', 'newFolder', 'level2', 'newNested', 'level3'],
    'concurrent first opens share one complete import');
  fixture.providerCalls.length = 0;
  const { mounts: imported } = await (await call('', {}, legacyCookie)).json();
  assert.deepEqual(imported[0].folders.map(({ id }) => id), ['empty', 'deep', 'newFolder']);
  assert.equal((await call(legacyMount + '?folder=deep', {}, legacyCookie)).status, 200);
  assert.deepEqual(fixture.providerCalls, []);

  assert.equal((await call(prefix, { method: 'DELETE' })).status, 204);
  assert.equal((await call(prefix + '/folders')).status, 404);
  assert.equal((await call('/accounts/' + second.id, { method: 'DELETE' })).status, 204);
  assert.deepEqual((await (await call('')).json()).mounts.map(({ name }) => name), ['Second folder']);
});

test('Drive resumes by Google subject and file across authorized browser mounts', { skip: !database }, async (t) => {
  const fixture = await startFreeDriveFixture(database);
  t.after(() => fixture.close());
  async function device() {
    const secret = randomBytes(32).toString('base64url');
    const mount = await fixture.seedLegacyMount(secret);
    const url = 'http://127.0.0.1:' + fixture.port + '/api/drive/mounts/' + mount;
    const headers = { Cookie: 'pdfit_drive_browser=' + secret, 'Content-Type': 'application/json' };
    assert.equal((await fetch(url + '/folders', { headers })).status, 200);
    const position = url + '/books/pdfOne/position';
    return {
      position,
      indicators: visible => fetch(url + '/books/pdfOne/indicators', { headers, method: 'PUT', body: JSON.stringify({ visible }) }),
      get: (target = position) => fetch(target, { headers }),
      save: page => fetch(position, { headers, method: 'PUT', body: JSON.stringify({ page }) }),
    };
  }
  const a = await device();
  const b = await device();
  assert.equal(await (await a.get()).json(), null);
  assert.equal((await a.save(17)).status, 204);
  assert.equal((await b.get(a.position)).status, 404);
  assert.deepEqual(await (await b.get()).json(), { page: 17 });
  assert.equal((await b.save(1)).status, 204);
  assert.equal((await b.save(1.5)).status, 400);
  assert.deepEqual(await (await a.get()).json(), { page: 1 });
  assert.equal((await a.indicators('false')).status, 400);
  assert.equal((await a.indicators(false)).status, 204);
  assert.deepEqual(await (await b.get()).json(), { page: 1, showIndicators: false });
  assert.equal((await b.save(7)).status, 204);
  assert.deepEqual(await (await a.get()).json(), { page: 7, showIndicators: false });
  assert.equal((await b.indicators(true)).status, 204);
  assert.deepEqual(await (await a.get()).json(), { page: 7, showIndicators: true });
});

test('Drive covers and PDFit metadata persist without writes to Google Drive', { skip: !database }, async (t) => {
  const fixture = await startFreeDriveFixture(database);
  t.after(() => fixture.close());
  const origin = 'http://127.0.0.1:' + fixture.port + '/api/drive';
  const secret = randomBytes(32).toString('base64url');
  const mountId = await fixture.seedLegacyMount(secret);
  const mount = '/mounts/' + mountId;
  const book = mount + '/books/pdfOne';
  const call = (path, method = 'GET', body, browser = secret) => fetch(origin + path, {
    method, headers: { Cookie: 'pdfit_drive_browser=' + browser, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = async (...args) => {
    const response = await call(...args);
    assert.ok(response.ok, await response.clone().text());
    return response.json();
  };
  assert.equal((await call(mount + '/folders')).status, 200);
  fixture.providerCalls.length = 0;
  assert.deepEqual(await json(book, 'PATCH', { favorite: true }), { favorite: true, tags: [], clipCount: 0 });
  await Promise.all(['Reference', 'AI'].map((tag) => json(book, 'PATCH', { tag, assigned: true })));
  const tags = (await json('/books?collection=tags'))?.entries[0].details.tags;
  assert.deepEqual([...tags].sort(), ['AI', 'Reference']);
  assert.equal((await call(book, 'PATCH', { favorite: true }, 'foreign')).status, 404);
  assert.deepEqual((await json('/books?collection=favorites')).entries.map(({ id }) => id), ['pdfOne']);

  const commentId = randomUUID();
  const query = new URLSearchParams({ folder: mountId, filename: 'Example.pdf', driveFileId: 'pdfOne' });
  const comments = '/book-comments?' + query;
  assert.equal((await json(comments + '&id=' + commentId, 'POST', { body: 'Drive note', referencePages: [1] })).body, 'Drive note');
  assert.equal((await json(comments)).total, 1);
  assert.equal((await call(comments, 'GET', undefined, 'foreign')).status, 404);
  assert.deepEqual(await json('/book-comments/counts', 'POST', { books: [Object.fromEntries(query)] }), [1]);

  const clipId = randomUUID();
  const clip = {
    operationId: clipId, pageIndex: 0, rect: { x: 1, y: 2, width: 10, height: 20 }, borderColor: '#ffaabb',
    imageMimeType: 'image/png',
    imageBase64: (await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toBuffer()).toString('base64'),
  };
  assert.equal((await json(book + '/clips', 'POST', clip)).id, clipId);
  assert.equal((await json(book + '/clips', 'POST', clip)).id, clipId, 'retry is idempotent');
  assert.equal((await json(book + '/clips')).length, 1);
  const imagePath = book + '/clips/' + clipId + '/image';
  assert.equal((await call(imagePath)).headers.get('content-type'), 'image/jpeg');
  assert.equal((await call(imagePath, 'GET', undefined, 'foreign')).status, 404);
  assert.equal((await json(book + '/clips/' + clipId, 'PATCH', { comment: 'Clip memo' })).comment, 'Clip memo');
  const capture = { previousRect: clip.rect, pageIndex: 0, rect: { ...clip.rect, width: 30 }, imageMimeType: 'image/png',
    imageBase64: (await sharp({ create: { width: 6, height: 2, channels: 3, background: 'blue' } }).png().toBuffer()).toString('base64') };
  const changed = await json(book + '/clips/' + clipId, 'PATCH', { capture });
  assert.deepEqual(changed.rect, capture.rect);
  assert.equal(changed.comment, 'Clip memo');
  assert.equal((await sharp(Buffer.from(await (await call(imagePath)).arrayBuffer())).metadata()).width, 6);
  assert.equal((await call(book + '/clips/' + clipId, 'PATCH', { capture })).status, 409);
  assert.equal((await json('/books?collection=myClips')).entries[0].details.clipCount, 1);
  assert.deepEqual(fixture.providerCalls, [], 'metadata requests stay in PostgreSQL');

  assert.equal((await call(book + '/cover')).status, 202);
  let cover;
  for (let attempt = 0; attempt < 75; attempt++) {
    await delay(125);
    cover = await call(book + '/cover');
    if (cover.status !== 202) break;
  }
  assert.equal(cover.status, 200);
  assert.equal((await sharp(Buffer.from(await cover.arrayBuffer())).metadata()).format, 'jpeg');
  assert.ok((await readdir(fixture.coverRoot, { recursive: true })).some((name) => name.endsWith('.jpg')));
  fixture.providerCalls.length = 0;
  assert.equal((await call(book + '/cover')).status, 200);
  assert.deepEqual(fixture.providerCalls, [], 'cover hit stays on local volume');
  assert.equal((await call(book + '/cover', 'GET', undefined, 'foreign')).status, 404);
  const overridePath = book + '/cover-override';
  const coverBytes = await sharp({ create: { width: 16, height: 24, channels: 3, background: '#e13726' } }).png().toBuffer();
  const putCover = (browser = secret) => fetch(origin + overridePath + '/image?folder=client&filename=arbitrary&source=upload', {
    method: 'PUT', headers: { Cookie: 'pdfit_drive_browser=' + browser, 'Content-Type': 'application/octet-stream' }, body: coverBytes,
  });
  assert.equal((await putCover()).status, 200);
  const override = await json(overridePath);
  assert.ok(override.version);
  assert.equal((await call(overridePath, 'GET', undefined, 'foreign')).status, 404);
  assert.equal((await putCover(randomBytes(32).toString('base64url'))).status, 404);
  const savedCover = await call(book + '/cover');
  assert.equal(savedCover.headers.get('content-type'), 'image/jpeg');
  const savedImage = await sharp(Buffer.from(await savedCover.arrayBuffer())).metadata();
  assert.deepEqual([savedImage.format, savedImage.width, savedImage.height], ['jpeg', 16, 24]);
  assert.equal((await call(overridePath + '?folder=client&filename=arbitrary', 'DELETE')).status, 200);
  assert.deepEqual(await json(overridePath), { version: null });
  assert.equal((await call(book + '/cover')).headers.get('content-type'), 'image/jpeg');

  fixture.renamePdf('Renamed.pdf');
  const page = await json(mount + '/folders?folder=deep', 'POST');
  assert.equal(page.entries.find(({ id }) => id === 'pdfOne').name, 'Renamed.pdf');
  assert.equal(page.entries.find(({ id }) => id === 'pdfOne').details.clipCount, 1);
  assert.equal((await json('/books?collection=favorites')).entries[0].name, 'Renamed.pdf');
  assert.equal((await json(comments)).total, 1, 'comments use file identity instead of name');
  assert.equal((await call(book + '/clips/' + clipId, 'DELETE')).status, 204);
  assert.deepEqual((await json('/books?collection=myClips')).entries, []);
  assert.equal((await call(comments + '&id=' + commentId, 'DELETE')).status, 204);
  await json(book, 'PATCH', { tag: 'AI', assigned: false });
  assert.deepEqual((await json('/books?collection=tags')).entries[0].details.tags, ['Reference']);
  await json(book, 'PATCH', { favorite: false });
  assert.deepEqual((await json('/books?collection=favorites')).entries, []);
});

test('Drive tags share local tag identity, counts, rename, and deletion', { skip: !database }, async (t) => {
  const fixture = await startFreeDriveFixture(database);
  t.after(() => fixture.close());
  const secret = randomBytes(32).toString('base64url');
  const mountId = await fixture.seedLegacyMount(secret);
  await fixture.simulateLegacyTags(mountId, ['Shared topic', 'Previously saved']);
  const base = 'http://127.0.0.1:' + fixture.port + '/api/drive';
  const get = async (path, cookie = secret) => {
    const response = await fetch(base + path, { headers: { Cookie: 'pdfit_drive_browser=' + cookie } });
    assert.equal(response.status, 200);
    return response.json();
  };
  await get('/mounts/' + mountId + '/folders');
  const summaries = await get('/library-tags/summary');
  const topic = summaries.find(({ name }) => name === 'Shared topic');
  assert.equal(topic.bookCount, 2);
  assert.equal(summaries.find(({ name }) => name === 'Previously saved').bookCount, 1);
  const books = await get('/library-tags/Shared%20topic/books');
  assert.deepEqual(books.map(({ filename }) => filename), ['Local.pdf', 'Example.pdf']);
  assert.equal(books[1].freeDrive.fileId, 'pdfOne');
  assert.equal((await get('/library-tags/index')).find(({ name }) => name === 'Shared topic').books.length, 2);
  assert.equal((await get('/library-tags/Shared%20topic/books', randomBytes(32).toString('base64url'))).length, 1);
  assert.equal((await fixture.localStore.updateTagDetails(topic.id, {
    previousName: topic.name, name: 'Renamed topic', color: '#123456',
  })).status, 'updated');
  assert.equal((await get('/library-tags/Renamed%20topic/books')).length, 2);
  await fixture.localStore.purgeOrphanTags();
  assert.equal((await get('/library-tags/Previously%20saved/books')).length, 1);
  await fixture.localStore.deleteTag('Renamed topic');
  assert.deepEqual(await get('/library-tags/Renamed%20topic/books'), []);
  const folder = await get('/mounts/' + mountId + '/folders?folder=deep');
  assert.deepEqual(folder.entries.find(({ id }) => id === 'pdfOne').details.tags, ['Previously saved']);
});
