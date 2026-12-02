
import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import {
  FREE_DRIVE_BRIDGE_PATH, FREE_DRIVE_PATH, driveIdPattern, parseDriveAccess, parseDriveClaim, parseDriveMountInput,
  parseDrivePairing, secretPattern, uuidPattern, type DriveFolderPage, type DriveLibraryState,
} from '../../common/protocol/free-drive/index.js';
import { parsePdfitByteRange } from '../routes/remoteFolders.js';
import { createFreeDriveStore, type Grant } from './store.js';
import { createFreeDriveClient, DriveRouteError, parseFolderReference } from './drive.js';

const cookieName = 'pdfit_drive_browser';
const ownerDigest = (cookie: string) => createHash('sha256').update(cookie).digest('base64url');

export async function createPdfitFreeDriveRouter(pool: Pool, origin: string, send = fetch): Promise<ReturnType<typeof Router>> {
  const bridgeOrigin = new URL(origin);
  if (bridgeOrigin.protocol !== 'https:' || bridgeOrigin.origin !== origin) {
    throw new Error('The Free Drive OAuth bridge must be an HTTPS origin.');
  }
  const store = createFreeDriveStore(pool);
  await store.ensureSchema();
  const router = Router();
  const tokens = new Map<string, { accessToken: string; expiresAt: number }>();
  const pending = new Map<string, Promise<string>>();

  function bridge(path: string, secret: string, method = 'POST') {
    return send(new URL(FREE_DRIVE_BRIDGE_PATH + path, bridgeOrigin), {
      method, headers: { Authorization: 'Bearer ' + secret },
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
  }

  async function access(grant: Grant) {
    const cached = tokens.get(grant.grant_id);
    if (cached && cached.expiresAt > Date.now() + 30_000) return cached.accessToken;
    if (tokens.size >= 256) tokens.clear();
    const existing = pending.get(grant.grant_id);
    if (existing) return existing;
    const request = (async () => {
      const response = await bridge('/grants/' + grant.grant_id + '/token', grant.request_secret);
      if (!response.ok) {
        await response.body?.cancel();
        throw new DriveRouteError([401, 403, 404, 409].includes(response.status) ? 409 : 503);
      }
      const token = parseDriveAccess(await response.json());
      if (token.expiresAt <= Date.now()) throw new DriveRouteError(503);
      tokens.set(grant.grant_id, token);
      return token.accessToken;
    })();
    pending.set(grant.grant_id, request);
    try { return await request; } finally { pending.delete(grant.grant_id); }
  }

  async function drainRetired(owner: string) {
    const retired = await store.retired(owner);
    await Promise.allSettled(retired.map(async (grant) => {
      tokens.delete(grant.grant_id);
      const response = await bridge('/grants/' + grant.grant_id, grant.request_secret, 'DELETE');
      if (response.ok) await store.retireComplete(grant.grant_id);
      else await response.body?.cancel();
    }));
  }

  function browserSecret(req: Request) {
    const value = req.get('cookie')?.split(';').map((item) => item.trim())
      .find((item) => item.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    return value && secretPattern.test(value) ? value : null;
  }

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // Local/SMB APIs may be reachable on LAN. Drive uses an isolated browser session.
    const fetchSite = req.get('sec-fetch-site');
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') { res.status(403).end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('origin')) {
      try {
        if (new URL(req.get('origin')!).host !== req.get('host')) { res.status(403).end(); return; }
      } catch { res.status(403).end(); return; }
    }
    next();
  });

  type Action = (req: Request, res: Response, owner: string) => Promise<void>;
  function handler(fn: Action, startSession = false) {
    return (req: Request, res: Response) => {
      let secret = browserSecret(req);
      if (!secret && startSession) {
        secret = randomBytes(32).toString('base64url');
        res.cookie(cookieName, secret, {
          httpOnly: true, sameSite: 'strict', path: FREE_DRIVE_PATH, maxAge: 365 * 24 * 60 * 60 * 1000,
          secure: req.secure || Boolean(req.get('origin')?.startsWith('https://')),
        });
      }
      void fn(req, res, secret ? ownerDigest(secret) : '').catch((error: unknown) => {
        if (res.headersSent) { res.destroy(); return; }
        res.status(error instanceof DriveRouteError ? error.status : 503).end();
      });
    };
  }

  function id(value: string) {
    if (!uuidPattern.test(value)) throw new DriveRouteError(404);
    return value;
  }

  function pageToken(req: Request) {
    const value = req.query.pageToken;
    if (value !== undefined && (typeof value !== 'string' || value.length > 4096)) throw new DriveRouteError(400);
    return value;
  }

  async function driveForMount(owner: string, mountId: string) {
    const mount = await store.mount(owner, id(mountId));
    if (!mount) throw new DriveRouteError(404);
    const root = { id: mount.folder_id, resourceKey: mount.resource_key };
    const drive = createFreeDriveClient(await access(mount), send, root);
    return { drive, root };
  }

  router.get('/', handler(async (_req, res, owner) => {
    const state = owner ? await store.state(owner) : { accounts: [], mounts: [] };
    if (owner) void drainRetired(owner).catch(() => undefined);
    res.json(state satisfies DriveLibraryState);
  }));

  router.post('/pairings', handler(async (_req, res, owner) => {
    const secret = randomBytes(32).toString('base64url');
    const response = await bridge('/pairings', secret);
    if (!response.ok) { await response.body?.cancel(); throw new DriveRouteError(503); }
    const pairing = parseDrivePairing(await response.json());
    const authorizationUrl = new URL(pairing.authorizationUrl);
    if (authorizationUrl.origin !== bridgeOrigin.origin ||
        authorizationUrl.pathname !== FREE_DRIVE_BRIDGE_PATH + '/oauth/start' ||
        authorizationUrl.searchParams.get('id') !== pairing.id) {
      throw new DriveRouteError(503);
    }
    await store.savePairing(owner, pairing.id, secret);
    res.status(201).json(pairing);
  }, true));

  router.delete('/pairings/:id', handler(async (req, res, owner) => {
    await store.cancelPairing(owner, id(req.params.id));
    void drainRetired(owner).catch(() => undefined);
    res.status(204).end();
  }));

  router.post('/pairings/:id/claim', handler(async (req, res, owner) => {
    const pairingId = id(req.params.id);
    const secret = await store.pairingSecret(owner, pairingId);
    if (!secret) throw new DriveRouteError(404);
    const response = await bridge('/pairings/' + pairingId + '/claim', secret);
    if (response.status !== 200) {
      await response.body?.cancel();
      res.status([202, 403, 404].includes(response.status) ? response.status : 503).end();
      return;
    }
    const claim = parseDriveClaim(await response.json());
    if (claim.id !== pairingId) throw new DriveRouteError(503);
    await store.finishPairing(owner, claim);
    void drainRetired(owner).catch(() => undefined);
    res.status(204).end();
  }));

  router.get('/accounts/:id/folders', handler(async (req, res, owner) => {
    const grant = await store.account(owner, id(req.params.id));
    if (!grant) throw new DriveRouteError(404);
    const drive = createFreeDriveClient(await access(grant), send);
    const page = await drive.listAccountFolders(pageToken(req));
    const result = { name: 'Google Drive', parentId: null, ...page } satisfies DriveFolderPage;
    res.json(result);
  }));

  router.delete('/accounts/:id', handler(async (req, res, owner) => {
    await store.removeAccount(owner, id(req.params.id));
    void drainRetired(owner).catch(() => undefined);
    res.status(204).end();
  }));

  router.post('/mounts', handler(async (req, res, owner) => {
    let input;
    try { input = parseDriveMountInput(req.body); } catch { throw new DriveRouteError(400); }
    const ref = input.folder.length <= 2048 ? parseFolderReference(input.folder.trim()) : null;
    if (!ref) throw new DriveRouteError(400);
    const grant = await store.account(owner, input.accountId);
    if (!grant) throw new DriveRouteError(404);
    const folder = await createFreeDriveClient(await access(grant), send, ref).getFolder(ref.id);
    await store.attach(owner, input.accountId, { id: folder.id, name: folder.name, resourceKey: folder.resourceKey ?? ref.resourceKey });
    res.status(204).end();
  }));

  router.delete('/mounts/:id', handler(async (req, res, owner) => {
    await store.removeMount(owner, id(req.params.id));
    res.status(204).end();
  }));

  router.get('/mounts/:id/folders', handler(async (req, res, owner) => {
    const folder = req.query.folder;
    if (folder !== undefined && (typeof folder !== 'string' || !driveIdPattern.test(folder))) throw new DriveRouteError(404);
    const { drive, root } = await driveForMount(owner, req.params.id);
    const listing: DriveFolderPage = await drive.contents(root.id, folder, pageToken(req));
    res.json(listing);
  }));

  const pdf = handler(async (req, res, owner) => {
    const { drive, root } = await driveForMount(owner, req.params.id);
    const file = await drive.pdf(root.id, req.params.fileId);
    const size = Number(file.size);
    if (!Number.isSafeInteger(size) || size < 0) throw new DriveRouteError(502);
    const header = req.get('range');
    const range = header ? parsePdfitByteRange(header, size) : null;
    res.type('application/pdf').setHeader('Accept-Ranges', 'bytes');
    if (header && !range) { res.status(416).setHeader('Content-Range', 'bytes */' + size).end(); return; }
    const expectedRange = range ? `bytes ${range.start}-${range.end}/${size}` : null;
    const expectedLength = range ? range.end - range.start + 1 : size;
    if (req.method === 'HEAD') {
      if (expectedRange) res.setHeader('Content-Range', expectedRange);
      res.status(range ? 206 : 200).setHeader('Content-Length', expectedLength).end();
      return;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    try {
      const reply = await drive.download(file.id, controller.signal, range?.header);
      if (!reply.body || reply.status !== (range ? 206 : 200)
          || (expectedRange && reply.headers.get('content-range') !== expectedRange)) {
        await reply.body?.cancel();
        throw new DriveRouteError(502);
      }
      if (expectedRange) res.setHeader('Content-Range', expectedRange);
      res.status(reply.status).setHeader('Content-Length', expectedLength);
      const stream = Readable.fromWeb(reply.body as import('node:stream/web').ReadableStream<Uint8Array>);
      await pipeline(stream, res);
    } finally {
      res.off('close', abort);
    }
  });
  router.head('/mounts/:id/pdf/:fileId', pdf);
  router.get('/mounts/:id/pdf/:fileId', pdf);
  return router;
}
