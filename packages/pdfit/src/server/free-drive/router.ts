import { KeyedWork } from '../services/keyedWork.js';

import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import {
  FREE_DRIVE_BOOK_ROUTE, FREE_DRIVE_BRIDGE_PATH, FREE_DRIVE_COVER_OVERRIDE_SUFFIX, FREE_DRIVE_LIBRARY_TAGS_PATH, FREE_DRIVE_PATH, driveIdPattern, freeDriveMountedFolders, parseDriveAccess, parseDriveBookChange, parseDriveBookCollection, parseDriveClaim, parseDriveMountInput,
  parseDrivePairing, secretPattern, uuidPattern, type DriveFolderPage, type DriveLibraryState,
} from '../../common/protocol/free-drive/index.js';
import { parsePdfitByteRange } from '../routes/byteRange.js';
import type { WorkspaceMemoryCache } from '../services/workspaceMemoryCache.js';
import { createFreeDriveStore, type Grant, type MountedFolder } from './store.js';
import { createFreeDriveClient, DriveRouteError, parseFolderReference, type IndexedDriveEntry } from './drive.js';
import { createDriveBookDetails } from './bookDetails.js';
import { createPostgresBookComments } from '../postgres/bookComments.js';
import { createThreadRouter } from '../routes/commentPosts.js';
import { listPublications, removePublication } from '../postgres/commentPosts.js';
import { createBookCommentsRouter } from '../routes/bookComments.js';
import { validBookmarkRequest, validBookmarkUpdate } from '../api/bookmarks/index.js';
import { createDriveCovers, type FreeDriveCoverOptions } from './covers.js';
import { createDriveTagLibrary, type LocalTagLibrary } from './tagLibrary.js';
import { createCoversRouter } from '../routes/covers.js';
import { createCoverOverrideStore } from '../covers/coverOverrideStore.js';

const cookieName = 'pdfit_drive_browser';
const ownerDigest = (cookie: string) => createHash('sha256').update(cookie).digest('base64url');

function sameEntry(previous: IndexedDriveEntry | undefined, entry: IndexedDriveEntry) {
  return previous?.name === entry.name && previous.kind === entry.kind && previous.parentId === entry.parentId &&
    (previous.size ?? null) === (entry.size ?? null) && (previous.modifiedAt ?? null) === (entry.modifiedAt ?? null) &&
    (!entry.resourceKey || previous.resourceKey === entry.resourceKey);
}

export async function createPdfitFreeDriveRouter(
  pool: Pool, origin: string, send = fetch, initializeSchema = true, memoryCache?: WorkspaceMemoryCache,
  coverOptions?: FreeDriveCoverOptions,
  localTags?: LocalTagLibrary,
): Promise<ReturnType<typeof Router>> {
  const bridgeOrigin = new URL(origin);
  if (bridgeOrigin.protocol !== 'https:' || bridgeOrigin.origin !== origin) {
    throw new Error('The Free Drive OAuth bridge must be an HTTPS origin.');
  }
  const store = createFreeDriveStore(pool);
  const details = createDriveBookDetails(pool);
  if (initializeSchema) await store.ensureSchema();
  const router = Router();
  type AccessToken = { accessToken: string; expiresAt: number };
  const tokens = memoryCache?.namespace<string, AccessToken>('free-drive-access-tokens') ?? new Map<string, AccessToken>();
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

  async function driveForMount(mount: MountedFolder) {
    return createFreeDriveClient(await access(mount), send, { id: mount.folder_id, resourceKey: mount.resource_key });
  }

  const cover = coverOptions && createDriveCovers(coverOptions, async (book) => {
    const [current] = await details.keys(book.owner, [{ mountId: book.mountId, fileId: book.filename }]);
    if (!current || current.accountId !== book.accountId) throw new DriveRouteError(404);
    const mount = await store.mount(book.owner, book.mountId);
    if (!mount) throw new DriveRouteError(404);
    const drive = await driveForMount(mount);
    const keys = new Map((await store.entryPath(book.owner, book.mountId, book.filename))
      .flatMap(({ id, resourceKey }) => resourceKey ? [[id, resourceKey]] : []));
    const { entry: file } = await drive.pdf(mount.folder_id, book.filename, keys);
    return { file, source: { kind: 'http', ...drive.thumbnailSource(file) } };
  });
  const overrides = coverOptions && createCoverOverrideStore(path.join(coverOptions.root, 'overrides'));

  router.get('/', handler(async (_req, res, owner) => {
    const state = owner ? await store.state(owner) : { accounts: [], mounts: [] };
    if (owner) void drainRetired(owner).catch(() => undefined);
    res.json(state satisfies DriveLibraryState);
  }));
  if (localTags) router.use(FREE_DRIVE_LIBRARY_TAGS_PATH, createDriveTagLibrary(localTags, details, (req) => {
    const secret = browserSecret(req);
    return secret ? ownerDigest(secret) : null;
  }));

  async function bookKey(req: Request, owner: string) {
    const mountId = id(req.params.id);
    const fileId = req.params.fileId;
    if (!driveIdPattern.test(fileId)) throw new DriveRouteError(404);
    const [key] = await details.keys(owner, [{ mountId, fileId }]);
    if (!key) throw new DriveRouteError(404);
    return key;
  }
  if (overrides) {
    router.get(FREE_DRIVE_BOOK_ROUTE + FREE_DRIVE_COVER_OVERRIDE_SUFFIX, handler(async (req, res, owner) => {
      const book = await bookKey(req, owner);
      res.json({ version: (await overrides.get(book.folder, book.filename))?.version ?? null });
    }));
    const coverRouter = createCoversRouter({
      store: overrides, hasFile: async () => true,
      async resolveTarget(req) {
        const secret = browserSecret(req);
        if (!secret) return null;
        try { return await bookKey(req, ownerDigest(secret)); }
        catch (error) { if (error instanceof DriveRouteError && error.status === 404) return null; throw error; }
      },
    });
    router.use(FREE_DRIVE_BOOK_ROUTE + FREE_DRIVE_COVER_OVERRIDE_SUFFIX, (req, res, next) => {
      if (req.method !== 'PUT' && req.method !== 'DELETE') { res.status(405).end(); return; }
      coverRouter(req, res, next);
    });
  }

  // Include local posts even without a Drive session. Only this path receives the scoped cookie.
  router.get('/published-comments', handler(async (req, res, owner) => {
    const { page = '1', order = 'latest' } = req.query;
    if (typeof page !== 'string' || !/^[1-9]\d{0,8}$/.test(page) || (order !== 'latest' && order !== 'oldest')) {
      res.sendStatus(400);
      return;
    }
    res.json(await listPublications(pool, owner, Number(page), order));
  }));
  router.delete('/published-comments/:id', handler(async (req, res, owner) => {
    res.status(await removePublication(pool, owner, req.params.id) ? 204 : 404).end();
  }));

  router.use('/book-comments/thread', createThreadRouter(pool, 'drive', async (req, id) => {
    const secret = browserSecret(req);
    if (!secret) return false;
    const result = await pool.query(`SELECT 1 FROM free_drive_book_comments c
      JOIN free_drive_book_details d USING (folder,filename) WHERE c.id=$1 AND d.owner=$2`, [id, ownerDigest(secret)]);
    return result.rowCount === 1;
  }));
  router.use('/book-comments', createBookCommentsRouter({ bookComments: createPostgresBookComments(pool, 'free-drive') },
    async (req, books) => {
      const secret = browserSecret(req);
      if (!secret || books.some((book) => !uuidPattern.test(book.folder) || !driveIdPattern.test(book.driveFileId ?? ''))) {
        return books.map(() => null);
      }
      const keys = await details.keys(ownerDigest(secret), books.map((book) => ({ mountId: book.folder, fileId: book.driveFileId! })));
      if (req.method === 'POST' && req.path === '/' && keys[0]) await details.ensure(keys[0]);
      return keys;
    }));

  router.patch(FREE_DRIVE_BOOK_ROUTE, handler(async (req, res, owner) => {
    const key = await bookKey(req, owner);
    let change;
    try { change = parseDriveBookChange(req.body); } catch { throw new DriveRouteError(400); }
    await details.ensure(key);
    await details.change(key, change);
    res.json(await details.read(key));
  }));
  router.get('/books', handler(async (req, res, owner) => {
    const collection = parseDriveBookCollection(req.query.collection);
    if (!collection) throw new DriveRouteError(400);
    res.json({ name: 'Google Drive', entries: owner ? await details.collection(owner, collection) : [],
      parentId: null, nextPageToken: null } satisfies DriveFolderPage);
  }));
  router.get(FREE_DRIVE_BOOK_ROUTE + '/cover', handler(async (req, res, owner) => {
    const book = await bookKey(req, owner);
    const override = await overrides?.get(book.folder, book.filename);
    if (override) {
      const bytes = await readFile(override.path).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      });
      if (bytes) { res.type(override.type).set('X-Content-Type-Options', 'nosniff').send(bytes); return; }
    }
    const file = (await store.entryPath(owner, book.mountId, book.filename)).find(({ id }) => id === book.filename);
    if (!cover || !file || file.kind !== 'pdf') throw new DriveRouteError(404);
    const result = await cover(book, file);
    if (result.status !== 200) { res.status(result.status).end(); return; }
    res.type('jpeg').set('X-Content-Type-Options', 'nosniff').send(result.jpeg);
  }));

  router.get(FREE_DRIVE_BOOK_ROUTE + '/position', handler(async (req, res, owner) => {
    res.json(await details.position(await bookKey(req, owner)));
  }));
  router.put(FREE_DRIVE_BOOK_ROUTE + '/indicators', handler(async (req, res, owner) => {
    const visible = req.body?.visible;
    if (typeof visible !== 'boolean') throw new DriveRouteError(400);
    await details.saveIndicators(await bookKey(req, owner), visible);
    res.sendStatus(204);
  }));
  router.put(FREE_DRIVE_BOOK_ROUTE + '/position', handler(async (req, res, owner) => {
    const page = req.body?.page;
    if (!Number.isInteger(page) || page < 1 || page > 2147483647) throw new DriveRouteError(400);
    await details.savePosition(await bookKey(req, owner), page);
    res.sendStatus(204);
  }));
  router.get(FREE_DRIVE_BOOK_ROUTE + '/clips', handler(async (req, res, owner) => {
    res.json(await details.clips(await bookKey(req, owner)));
  }));
  router.post(FREE_DRIVE_BOOK_ROUTE + '/clips', handler(async (req, res, owner) => {
    if (!validBookmarkRequest(req.body)) throw new DriveRouteError(400);
    const key = await bookKey(req, owner);
    await details.ensure(key);
    res.status(201).json(await details.createClip(key, req.body));
  }));
  router.patch(FREE_DRIVE_BOOK_ROUTE + '/clips/:clipId', handler(async (req, res, owner) => {
    if (!validBookmarkUpdate(req.body) || (typeof req.body.comment === 'string' &&
        (req.body.comment.length > 10000 || req.body.comment.includes('\0')))) throw new DriveRouteError(400);
    res.json(await details.updateClip(await bookKey(req, owner), id(req.params.clipId), req.body));
  }));
  router.delete(FREE_DRIVE_BOOK_ROUTE + '/clips/:clipId', handler(async (req, res, owner) => {
    await details.deleteClip(await bookKey(req, owner), id(req.params.clipId));
    res.status(204).end();
  }));
  router.get(FREE_DRIVE_BOOK_ROUTE + '/clips/:clipId/image', handler(async (req, res, owner) => {
    res.type('jpeg').set('X-Content-Type-Options', 'nosniff').send(await details.clipImage(await bookKey(req, owner), id(req.params.clipId)));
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
    await store.attach(owner, input.accountId, ref, async (mount) => {
      const drive = await driveForMount(mount);
      return drive.scan(ref.id, ref.id, true);
    });
    res.status(204).end();
  }));

  router.delete('/mounts/:id', handler(async (req, res, owner) => {
    await store.removeMount(owner, id(req.params.id));
    res.status(204).end();
  }));

  // Concurrent first opens share the initial recursive import. A mount lock
  // belongs to this router, not to a checked-out database connection.
  const scans = new KeyedWork();
  async function refreshFolder(owner: string, mountId: string, folderId: string, manual: boolean) {
    const current = await store.mount(owner, mountId);
    if (!current) throw new DriveRouteError(404);
    const root = current.folder_id;
    if (current.indexed && !manual && await store.folderPage(owner, mountId, folderId)) return true;
    const path = await store.entryPath(owner, mountId, folderId);
    const knownKeys = new Map(path.flatMap(({ id, resourceKey }) => resourceKey ? [[id, resourceKey]] : []));
    const drive = await driveForMount(current);
    const initial = current.indexed ? undefined : await drive.scan(root, root, true);
    let entries: IndexedDriveEntry[] | undefined;
    if (!initial?.some(entry => entry.id === folderId)) {
      try { entries = await drive.scan(root, folderId, manual, knownKeys); }
      catch (error) {
        if (!(error instanceof DriveRouteError) || error.status !== 404) throw error;
      }
    } else entries = [];
    return store.updateCatalog(owner, mountId, async (latest, index) => {
      if (latest.grant_id !== current.grant_id || latest.resource_key !== current.resource_key ||
          latest.catalog_revision !== current.catalog_revision) throw new DriveRouteError(409);
      if (initial) await index.save(initial, root);
      if (!entries) { await index.forget(folderId, true); return false; }
      if (entries.length) await index.save(entries, manual ? folderId : undefined);
      return true;
    });
  }

  const mountedFolders = handler(async (req, res, owner) => {
    const folder = req.query.folder;
    if (folder !== undefined && (typeof folder !== 'string' || !driveIdPattern.test(folder))) throw new DriveRouteError(404);
    const mountId = id(req.params.id);
    const mount = await store.mount(owner, mountId);
    if (!mount) throw new DriveRouteError(404);
    const folderId = folder ?? mount.folder_id;
    const manual = req.method === freeDriveMountedFolders.syncMethod;
    const cached = await store.folderPage(owner, mountId, folderId);
    if (cached && !manual && mount.indexed) { res.json(cached); return; }

    const key = JSON.stringify([owner, mountId]);
    const exists = await scans.run(key, () => refreshFolder(owner, mountId, folderId, manual));
    const listing: DriveFolderPage | undefined = exists ? await store.folderPage(owner, mountId, folderId) : undefined;
    if (!listing) throw new DriveRouteError(404);
    res.json({ ...listing, catalogChanged: true } satisfies DriveFolderPage);
  });
  router.get(freeDriveMountedFolders.path, mountedFolders);
  router.post(freeDriveMountedFolders.path, mountedFolders);

  const pdf = handler(async (req, res, owner) => {
    const mountId = id(req.params.id);
    const fileId = req.params.fileId;
    if (!driveIdPattern.test(fileId)) throw new DriveRouteError(404);
    const mount = await store.mount(owner, mountId);
    if (!mount) throw new DriveRouteError(404);
    const drive = await driveForMount(mount);
    async function checkFile() {
      const cache = await store.entryPath(owner, mountId, fileId);
      const cachedFile = cache.find(({ id }) => id === fileId);
      const knownKeys = new Map(cache.flatMap(({ id, resourceKey }) => resourceKey ? [[id, resourceKey]] : []));
      const checked = await drive.pdf(mount.folder_id, fileId, knownKeys).catch(async (error: unknown) => {
        if (error instanceof DriveRouteError && error.status === 404 && cachedFile?.kind === 'pdf') {
          await store.updateCatalog(owner, mountId, async (_current, index) => {
            if (sameEntry(await index.entry(fileId), cachedFile)) await index.forget(fileId, false);
          });
        }
        throw error;
      });
      const byId = new Map(cache.map((entry) => [entry.id, entry]));
      if (checked.path.some((entry) => !sameEntry(byId.get(entry.id), entry))) {
        await store.updateCatalog(owner, mountId, async (_current, index) => {
          // A manual sync may have committed while Drive was checking the file.
          const current = await index.entry(fileId);
          if (cachedFile ? sameEntry(current, cachedFile) : !current) await index.save(checked.path);
        });
      }
      return checked;
    }
    const { entry: file, checksum } = await checkFile();
    const size = file.size!;
    const tag = checksum && /^[a-f0-9]{64}$/i.test(checksum) ? '"' + checksum + '"' : undefined;
    const ifRange = req.get('If-Range');
    const header = !ifRange || ifRange === tag ? req.get('range') : undefined;
    const range = header ? parsePdfitByteRange(header, size) : null;
    res.setHeader('Accept-Ranges', 'bytes');
    if (header && !range) { res.status(416).setHeader('Content-Range', 'bytes */' + size).end(); return; }
    const expectedRange = range ? `bytes ${range.start}-${range.end}/${size}` : null;
    const expectedLength = range ? range.end - range.start + 1 : size;
    const sendPdfHeaders = () => {
      if (tag) res.set('ETag', tag);
      if (req.query.download === '1') res.attachment(file.name);
      res.type('application/pdf').status(range ? 206 : 200).setHeader('Content-Length', expectedLength);
      if (expectedRange) res.setHeader('Content-Range', expectedRange);
    };
    if (req.method === 'HEAD') {
      sendPdfHeaders();
      res.end();
      return;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    try {
      const reply = await drive.download(file, controller.signal, range?.header);
      if (!reply.body || reply.status !== (range ? 206 : 200)
          || (expectedRange && reply.headers.get('content-range') !== expectedRange)
          || (reply.headers.has('content-length') && Number(reply.headers.get('content-length')) !== expectedLength)) {
        await reply.body?.cancel();
        throw new DriveRouteError(502);
      }
      sendPdfHeaders();
      const stream = Readable.fromWeb(reply.body as import('node:stream/web').ReadableStream<Uint8Array>);
      await pipeline(stream, res);
    } catch (error) {
      if (!controller.signal.aborted && !res.headersSent && error instanceof DriveRouteError && [404, 416, 502].includes(error.status)) {
        await checkFile();
      }
      throw error;
    } finally {
      res.off('close', abort);
    }
  });
  router.head('/mounts/:id/pdf/:fileId', pdf);
  router.get('/mounts/:id/pdf/:fileId', pdf);
  return router;
}
