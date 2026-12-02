
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createPdfitFreeDriveRouter, createPdfitServer } from '@pdfit/pdfit/server';
import { FREE_DRIVE_BRIDGE_PATH, FREE_DRIVE_PATH } from '@pdfit/pdfit/common/protocol/free-drive';

export const bridgeOrigin = 'https://pdfit-bridge.test';
const folderMime = 'application/vnd.google-apps.folder';

export async function startFreeDriveFixture(connectionString) {
  const schema = 'test_drive_' + randomUUID().replaceAll('-', '');
  const admin = new Pool({ connectionString });
  await admin.query('CREATE SCHEMA ' + schema);
  const pool = new Pool({ connectionString, options: '-c search_path=' + schema });
  const doc = await PDFDocument.create();
  doc.addPage().drawText('PDFit Drive fixture', { font: await doc.embedFont(StandardFonts.Helvetica), x: 36, y: 500, size: 15 });
  const bytes = Buffer.from(await doc.save());

  const folder = (id, name, parent, driveId) => ({ id, name, mimeType: folderMime, parents: parent ? [parent] : [], driveId });
  const pdf = (id, name, parent) => ({ id, name, mimeType: 'application/pdf', size: String(bytes.length), parents: [parent] });
  const accounts = [
    { subject: 'google-first', email: 'first@example.test', files: [folder('one', 'Shared name'), folder('two', 'Second folder'),
      folder('deep', 'Nested', 'one', 'team-drive'), pdf('pdfOne', 'Example.pdf', 'deep'), pdf('private', 'Outside.pdf', 'two')] },
    { subject: 'google-second', email: 'second@example.test', files: [folder('other', 'Shared name'), pdf('pdfOther', 'Different.pdf', 'other')] },
  ];
  const pairings = new Map();
  let nextAccount = 0;
  function approve(id, account = nextAccount++ % accounts.length) {
    const pairing = pairings.get(id);
    assert.ok(pairing, 'pairing exists');
    pairing.account = account;
  }
  function addNestedPdf() { accounts[0].files.push(pdf('added', 'Newly added.pdf', 'deep')); }

  async function provider(input, init = {}) {
    const url = new URL(input);
    const authorization = new Headers(init.headers).get('authorization');
    if (url.origin === bridgeOrigin) {
      const path = url.pathname.slice(FREE_DRIVE_BRIDGE_PATH.length);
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
      if (parent === 'deep') {
        assert.equal(url.searchParams.get('corpora'), 'drive');
        assert.equal(url.searchParams.get('driveId'), 'team-drive');
      }
      return Response.json({ files: parent ? account.files.filter((file) => file.parents[0] === parent) : account.files.filter((file) => file.mimeType === folderMime) });
    }
    const file = account.files.find((candidate) => candidate.id === fileId);
    if (!file) return new Response(null, { status: 404 });
    if (url.searchParams.get('alt') !== 'media') return Response.json(file);
    const range = new Headers(init.headers).get('range');
    if (!range) return new Response(bytes);
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(range);
    return new Response(bytes.subarray(Number(first), Number(last) + 1), {
      status: 206, headers: { 'Content-Range': 'bytes ' + first + '-' + last + '/' + bytes.length },
    });
  }

  const router = await createPdfitFreeDriveRouter(pool, bridgeOrigin, provider);
  const app = createPdfitServer({
    staticDir: fileURLToPath(new URL('../dist/', import.meta.url)),
    viewerBasePath: '/viewer', viewerIndexFile: 'viewer/index.html', commonRouters: [],
    extraRouters: [{ path: FREE_DRIVE_PATH, router }], logLabel: 'free-drive-fixture',
    configureApp(app) {
      app.post('/test/authorize/:id', (req, res) => { approve(req.params.id); res.status(204).end(); });
      app.get('/api/folders', (_req, res) => { res.json([{ name: 'Local books', fileCount: 0, isRoot: true }]); });
      app.get(['/api/favorites', '/api/bookmarks', '/api/tags/summary', '/api/tag-folders'], (_req, res) => { res.json([]); });
      app.get('/api/tags/untagged-count', (_req, res) => { res.json({ count: 0 }); });
      app.get('/api/events', (_req, res) => { res.type('text/event-stream').flushHeaders(); });
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { port: server.address().port, bytes, approve, addNestedPdf,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await pool.end();
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
      await admin.end();
    },
  };
}

if (process.argv.includes('--serve')) {
  const fixture = await startFreeDriveFixture(process.env.FREE_DRIVE_TEST_DATABASE_URL);
  console.log('free-drive-fixture http://127.0.0.1:' + fixture.port);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void fixture.close());
}
