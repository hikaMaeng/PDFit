
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createFreeDriveStore, createPdfitFreeDriveRouter, createPdfitServer, createPdfitTaskScheduler } from '@pdfit/pdfit/server';
import { createPostgresMetadataStore } from '@pdfit/pdfit/server/postgres';
import { FREE_DRIVE_BRIDGE_PATH, FREE_DRIVE_PATH } from '@pdfit/pdfit/common/protocol/free-drive';

export const bridgeOrigin = 'https://pdfit-bridge.test';
const folderMime = 'application/vnd.google-apps.folder';

export async function startFreeDriveFixture(connectionString, { browser = false } = {}) {
  const schema = 'test_drive_' + randomUUID().replaceAll('-', '');
  const admin = new Pool({ connectionString });
  await admin.query('CREATE SCHEMA ' + schema);
  const pool = new Pool({ connectionString, options: '-c search_path=' + schema });
  const doc = await PDFDocument.create();
  doc.addPage().drawText('PDFit Drive fixture', { font: await doc.embedFont(StandardFonts.Helvetica), x: 36, y: 500, size: 15 });
  const bytes = Buffer.from(await doc.save());
  const coverRoot = await mkdtemp(path.join(tmpdir(), 'pdfit-drive-covers-'));
  const sample = path.join(coverRoot, 'sample.pdf');
  await writeFile(sample, bytes);
  const localStore = await createPostgresMetadataStore(pool, path.join(coverRoot, 'local-bookmarks'));
  await localStore.syncBooks([{ folder: 'Local books', filename: 'Local.pdf', size: bytes.length, modified_at: '' }]);
  await localStore.addTag('Local books', 'Local.pdf', 'Shared topic');
  const scheduler = createPdfitTaskScheduler({ concurrency: 1, logLabel: 'free-drive-fixture' });
  const fixtureScheduler = {
    submit: scheduler.submit.bind(scheduler),
    register(definition) {
      scheduler.register({ ...definition, async prepare(task) {
        const payload = await definition.prepare(task);
        assert.equal(new URL(payload.source.url).origin, 'https://www.googleapis.com');
        assert.match(payload.source.headers.Authorization, /^Bearer fixture-/);
        return { ...payload, source: { kind: 'file', path: sample } };
      } });
    },
  };

  const folder = (id, name, parent, driveId) => ({ id, name, mimeType: folderMime, parents: parent ? [parent] : [], driveId });
  const pdf = (id, name, parent) => ({ id, name, mimeType: 'application/pdf', size: String(bytes.length), parents: [parent] });
  const accounts = [
    { subject: 'google-first', email: 'first@example.test', files: [folder('one', 'Shared name'), folder('two', 'Second folder'),
      folder('deep', 'Nested', 'one', 'team-drive'), folder('empty', 'Empty', 'one'),
      folder('level2', 'Level two', 'deep'), folder('level3', 'Level three', 'level2'),
      pdf('pdfOne', 'Example.pdf', 'deep'), pdf('private', 'Outside.pdf', 'two')] },
    { subject: 'google-second', email: 'second@example.test', files: [folder('other', 'Shared name'), pdf('pdfOther', 'Different.pdf', 'other')] },
  ];
  const pairings = new Map();
  const providerCalls = [];
  let incompleteFolder = null;
  let removedOnDownload = null;
  let nextAccount = 0;
  function approve(id, account = nextAccount++ % accounts.length) {
    const pairing = pairings.get(id);
    assert.ok(pairing, 'pairing exists');
    pairing.account = account;
  }
  function addNestedPdf() {
    if (!accounts[0].files.some(({ id }) => id === 'added')) accounts[0].files.push(pdf('added', 'Newly added.pdf', 'deep'));
  }
  function addNestedFolder() {
    if (!accounts[0].files.some(({ id }) => id === 'newNested')) accounts[0].files.push(folder('newNested', 'New nested folder', 'deep'));
  }
  function addFolder() {
    accounts[0].files.push(folder('newFolder', 'New folder', 'one'), pdf('newChild', 'New child.pdf', 'newFolder'));
  }
  function movePdfOutside() {
    accounts[0].files.find(({ id }) => id === 'pdfOne').parents = ['two'];
  }

  async function provider(input, init = {}) {
    const url = new URL(input);
    const authorization = new Headers(init.headers).get('authorization');
    if (url.origin === bridgeOrigin) {
      const path = url.pathname.slice(FREE_DRIVE_BRIDGE_PATH.length);
      providerCalls.push(['bridge', path]);
      if (path === '/pairings') {
        const id = randomUUID();
        pairings.set(id, { authorization, account: null });
        return Response.json({ id, authorizationUrl: bridgeOrigin + FREE_DRIVE_BRIDGE_PATH + '/oauth/start?id=' + id }, { status: 201 });
      }
      const id = path.split('/')[2];
      const pair = pairings.get(id);
      if (!pair || pair.authorization !== authorization) return new Response(null, { status: 404 });
      if (init.method === 'DELETE') { pairings.delete(id); return new Response(null, { status: 204 }); }
      if (pair.account === null) return new Response(null, { status: 202 });
      const { subject, email } = accounts[pair.account];
      if (path.endsWith('/claim')) return Response.json({ id, subject, email });
      return Response.json({ accessToken: 'fixture-' + pair.account, expiresAt: Date.now() + 600_000 });
    }

    assert.equal(url.origin, 'https://www.googleapis.com');
    assert.equal(url.searchParams.get('supportsAllDrives'), 'true');
    const account = accounts[Number(authorization?.replace('Bearer fixture-', ''))];
    assert.ok(account);
    const fileId = url.pathname.split('/')[4];
    if (!fileId) {
      const filter = url.searchParams.get('q');
      const parent = filter.match(/'([\w-]+)' in parents/)?.[1];
      const token = url.searchParams.get('pageToken');
      providerCalls.push(['list', parent ?? '', token]);
      if (parent === 'deep') {
        assert.equal(url.searchParams.get('corpora'), 'drive');
        assert.equal(url.searchParams.get('driveId'), 'team-drive');
      }
      const items = parent ? account.files.filter((file) => file.parents[0] === parent) : account.files.filter((file) => file.mimeType === folderMime);
      return Response.json({
        files: token ? items.slice(1) : items.slice(0, 1),
        nextPageToken: !token && items.length > 1 ? 'next-page' : undefined,
        incompleteSearch: parent === incompleteFolder,
      });
    }
    providerCalls.push([url.searchParams.get('alt') === 'media' ? 'media' : 'metadata', fileId]);
    const file = account.files.find((candidate) => candidate.id === fileId);
    if (!file) return new Response(null, { status: 404 });
    if (url.searchParams.get('alt') !== 'media') return Response.json(file);
    if (removedOnDownload === fileId) {
      account.files = account.files.filter(({ id }) => id !== fileId);
      return new Response(null, { status: 404 });
    }
    const range = new Headers(init.headers).get('range');
    if (!range) return new Response(bytes);
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(range);
    return new Response(bytes.subarray(Number(first), Number(last) + 1), {
      status: 206, headers: { 'Content-Range': 'bytes ' + first + '-' + last + '/' + bytes.length },
    });
  }

  const router = await createPdfitFreeDriveRouter(pool, bridgeOrigin, provider, true, undefined,
    { scheduler: fixtureScheduler, root: coverRoot }, localStore);
  async function seedLegacyMount(secret, accountIndex = 0) {
    const owner = createHash('sha256').update(secret).digest('base64url');
    const accountId = randomUUID();
    const grantId = randomUUID();
    const mountId = randomUUID();
    const authorization = 'Bearer ' + randomBytes(32).toString('base64url');
    pairings.set(grantId, { authorization, account: accountIndex });
    const { subject, email, files: [root] } = accounts[accountIndex];
    await pool.query(`INSERT INTO free_drive_accounts (owner,id,subject,email,grant_id,request_secret)
      VALUES ($1,$2,$3,$4,$5,$6)`, [owner, accountId, subject, email, grantId, authorization.slice(7)]);
    await pool.query(`INSERT INTO free_drive_mounts (owner,id,account_id,folder_id,name)
      VALUES ($1,$2,$3,$4,$5)`, [owner, mountId, accountId, root.id, root.name]);
    return mountId;
  }
  const browserSecret = browser ? randomBytes(32).toString('base64url') : '';
  const browserMount = browser ? await seedLegacyMount(browserSecret) : '';
  if (browser) {
    await seedLegacyMount(browserSecret, 1);
    await pool.query(`INSERT INTO free_drive_mounts (owner,id,account_id,folder_id,name)
      SELECT owner,$1,account_id,'two','Second folder' FROM free_drive_mounts WHERE id=$2`, [randomUUID(), browserMount]);
  }
  const browserAccount = browser ? { accountId: randomUUID(), email: 'library@example.test' } : null;
  const app = createPdfitServer({
    staticDir: fileURLToPath(new URL('../dist/', import.meta.url)),
    viewerBasePath: '/viewer', viewerIndexFile: 'viewer/index.html', commonRouters: [],
    extraRouters: [{ path: FREE_DRIVE_PATH, router }], logLabel: 'free-drive-fixture',
    configureApp(app) {
      if (browser) {
        app.get('/api/auth/get-session', (_req, res) => res.json(browserAccount));
        app.get('/test/library', (_req, res) => {
          res.cookie('pdfit_drive_browser', browserSecret, { httpOnly: true, sameSite: 'strict', path: FREE_DRIVE_PATH });
          res.redirect('/drive/' + browserMount);
        });
        app.get('/test/source', (_req, res) => res.type('html').send(
          '<title>Drive fixture source</title><form method="post"><button>Add new PDF to fixture Drive</button>'
          + '<button formaction="/test/folder">Add folder to fixture Drive</button></form>'));
        app.post('/test/source', (_req, res) => {
          addNestedPdf();
          res.redirect(303, '/drive/' + browserMount + '?folder=deep');
        });
        app.post('/test/folder', (_req, res) => {
          addNestedFolder();
          res.redirect(303, '/drive/' + browserMount + '?folder=deep');
        });
      }
      app.post('/test/authorize/:id', (req, res) => { approve(req.params.id); res.status(204).end(); });
      app.get('/api/covers/candidates', (_req, res) => { res.json({ candidates: [], failedSources: [] }); });
      app.get('/api/folders', (_req, res) => { res.json([
        { name: 'Local books', pdfCount: 0, isRoot: true },
        { name: 'Local books/Local subfolder', pdfCount: 0, isRoot: false },
      ]); });
      app.get(['/api/favorites', '/api/bookmarks', '/api/tags/summary', '/api/tag-folders'], (_req, res) => { res.json([]); });
      app.get('/api/tags/untagged-count', (_req, res) => { res.json({ count: 0 }); });
      app.get('/api/events', (_req, res) => { res.type('text/event-stream').flushHeaders(); });
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { port: server.address().port, bytes, approve, addNestedPdf, addNestedFolder, addFolder, movePdfOutside, seedLegacyMount, providerCalls, coverRoot, localStore,
    async simulateLegacyTags(mountId, names) {
      await pool.query(`INSERT INTO free_drive_book_details(folder,filename,owner,account_id,tags)
        SELECT owner || ':' || account_id,'pdfOne',owner,account_id,$2 FROM free_drive_mounts WHERE id=$1`, [mountId, names]);
      await pool.query("DELETE FROM schema_migrations WHERE id='free-drive-shared-tags-v1'");
      await createFreeDriveStore(pool).ensureSchema();
    },
    renamePdf(name) { accounts[0].files.find(({ id }) => id === 'pdfOne').name = name; },
    setIncompleteFolder(folderId) { incompleteFolder = folderId; },
    removeOnDownload(fileId) { removedOnDownload = fileId; },
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await scheduler.stop();
      await rm(coverRoot, { recursive: true, force: true });
      await pool.end();
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
      await admin.end();
    },
  };
}

if (process.argv.includes('--serve')) {
  const fixture = await startFreeDriveFixture(process.env.FREE_DRIVE_TEST_DATABASE_URL, { browser: true });
  console.log('free-drive-fixture http://127.0.0.1:' + fixture.port);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void fixture.close());
}
