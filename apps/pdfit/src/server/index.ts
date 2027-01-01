import 'dotenv/config';
import { createServer } from 'node:http';
import { acceptsHost } from './runtime/hostRouter.js';
import { requestJob } from './runtime/accountJobs.js';
import { protectAccountCache } from './runtime/browserCache.js';
import express, { type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { postBoard, serveCommentPost, createPdfitServer, createPdfitTaskScheduler, readPdfitTaskSchedulerEnvironment } from '@pdfit/pdfit/server';
import { createFreeAuth } from './auth/index.js';
import { LIBRARY_API, TOKEN_PATH } from '@pdfit/pdfit/common/protocol/library-api';
import { libraryRouter } from './library-api/router.js';
import { tokenSettings } from './library-api/tokens.js';
import { readSettingsGrants } from './accounts/settings.js';
import { accountDeletion } from './accounts/deletion.js';
import { createAccountScopeRegistry } from './accounts/index.js';
import { accountMaintenance } from './runtime/maintenanceClient.js';
import { createAccountWorkspace } from './runtime/workspace.js';
import { readerMark, traceReader } from './runtime/readerTiming.js';
import { createPrivateSourceSync } from './runtime/sourceSync.js';
import { createBookShareStore } from './book-sharing/store.js';
import { createShareSourceResolver } from './book-sharing/sources.js';
import { ACCOUNT_DATABASE, AUTH_ROLE, accountRuntimeConfig, readRuntimeSecrets, requireGuestWithoutBackgroundTasks } from './runtime/config.js';

const config = accountRuntimeConfig();
const schedulerOptions = readPdfitTaskSchedulerEnvironment(process.env);
const scheduler = createPdfitTaskScheduler(schedulerOptions);
// PDFIT_BACKGROUND_TASKS=off: serve what a reader asks for and start no plan, backlog drain or recovery.
// See docs/15-development-server.md.
const backgroundTasks = scheduler.status().periodic;
requireGuestWithoutBackgroundTasks(config, backgroundTasks);
if (config.jobDirectory) await requestJob(config.jobDirectory, 'startup', 'all');
const secrets = await readRuntimeSecrets(config.runtimeFile);
const connection = { host: config.pgHost, port: config.pgPort };
const control = new Pool({ ...connection, database: ACCOUNT_DATABASE, user: AUTH_ROLE, password: secrets.authPassword, max: 8 });
control.on('error', (error) => console.error('[pdfit] database pool', error.message));
const registry = createAccountScopeRegistry({
  control, connection, secret: secrets.secret, accountsRoot: config.accountsRoot,
  bookVolumeRoot: config.booksRoot, generatedRoot: config.generatedRoot, maxActiveAccounts: 12,
});
type Workspace = Awaited<ReturnType<typeof createAccountWorkspace>>;
interface MountedWorkspace {
  workspace: Workspace;
  tokens: ReturnType<typeof tokenSettings>;
  release: () => void;
  readers: number;
  used: number;
}
const workspaces = new Map<string, Promise<MountedWorkspace>>();
const inflight = new Map<string, Set<{ response: Response; sessionId: string }>>();
let workspaceMutation: Promise<unknown> = Promise.resolve();

function hardClose(accountId: string, session?: string) {
  for (const { response, sessionId } of inflight.get(accountId) ?? []) {
    if (!session || sessionId === session) response.destroy();
  }
}

function trackWorkspaceRequest(accountId: string, mounted: MountedWorkspace, response: Response, sessionId: string) {
  if (response.destroyed) { mounted.readers--; return false; }
  const streams = inflight.get(accountId) ?? new Set();
  inflight.set(accountId, streams);
  const entry = { response, sessionId };
  streams.add(entry);
  const release = () => {
    if (!streams.delete(entry)) return;
    mounted.readers--;
    if (!streams.size) inflight.delete(accountId);
  };
  response.once('finish', release);
  response.once('close', release);
  return true;
}

async function removeWorkspace(accountId: string, deleting = false) {
  const entry = workspaces.get(accountId);
  if (!entry) return;
  workspaces.delete(accountId);
  const mounted = await entry.catch(() => null);
  if (!mounted) return;
  hardClose(accountId);
  try {
    mounted.workspace.assembly.roboReflection?.stop();
    if (deleting) await mounted.workspace.deletion.run({ accountId });
  } finally {
    try {
      await mounted.workspace.scheduler.stop();
    } finally {
      try { mounted.workspace.assembly.closeChunks(); }
      finally {
        mounted.workspace.memoryCache.dispose();
        mounted.release();
      }
    }
  }
}

const runtimeDeletion = accountDeletion<{ accountId: string }>();
runtimeDeletion.register('workspace', async ({ accountId }) => {
  // Queue behind pending mounts. Any later acquire must pass isReady again.
  const operation = workspaceMutation.then(async () => {
    const mounted = workspaces.has(accountId);
    try { await removeWorkspace(accountId, true); }
    finally { await registry.retire(accountId); }
    return { workspaces: Number(mounted) };
  });
  workspaceMutation = operation.catch(() => {});
  return operation;
});
const grants = await readSettingsGrants(config.state);
const options = {
  importBrowserSettings: (id: string) => grants.some(grant => grant.accountId === id),
  pool: control, baseURL: config.baseURL, trustedOrigins: config.trustedOrigins, secret: secrets.secret,
  isAccountReady: registry.isReady,
  provisionAccount: async (id: string) => {
    // Account databases are created and dropped by the maintenance process beside PostgreSQL.
    if (config.remoteDatabase) throw new Error('Account maintenance is unavailable on a remote database.');
    const pendingOwner = await control.query('SELECT 1 FROM pdfit_auth_bootstrap WHERE account_id=$1', [id]);
    if (pendingOwner.rowCount) throw new Error('The installation owner data is still being prepared.');
    await accountMaintenance(config, secrets.secret, 'provision', id);
  },
  ...(!config.remoteDatabase && {
    async beginAccountDeletion(id: string) {
      try {
        await accountMaintenance(config, secrets.secret, 'begin-deletion', id);
      } catch (error) {
        // The access cutoff may have committed even when a later participant failed.
        if (!await registry.isReady(id)) await runtimeDeletion.run({ accountId: id });
        throw error;
      }
      await runtimeDeletion.run({ accountId: id });
    },
    deleteAccount: async (id: string) => {
      await accountMaintenance(config, secrets.secret, 'delete', id);
    },
  }),
  onSessionsRevoked: ({ accountId, onlySessionId }: { accountId: string; onlySessionId?: string }) => hardClose(accountId, onlySessionId),
  isRegistrationOpen: async () => !config.remoteDatabase && (!config.requireOwnerBootstrap ||
    (await control.query("SELECT 1 FROM pdfit_auth_bootstrap b JOIN pdfit_account_databases d ON d.account_id = b.account_id::text WHERE d.state IN ('ready','deleting','deleted')")).rowCount === 1),
};
const auth = await createFreeAuth(options);
const sharingRoot = path.join(config.state, 'shared-pdfs');
const bookSharing = { root: sharingRoot, store: createBookShareStore(control, {
  resolve: createShareSourceResolver(registry.acquire, config.booksRootName),
}) };

runtimeDeletion.register('sharing-cache', async () => {
  bookSharing.store.invalidate();
  return {};
});

function workspaceFor(accountId: string): Promise<MountedWorkspace> {
  const operation = workspaceMutation.then(async () => {
    const current = await workspaces.get(accountId);
    if (current) {
      current.used = Date.now();
      current.readers++;
      return current;
    }
    if (workspaces.size >= 8) {
      const idle = (await Promise.all([...workspaces.values()])).filter(({ readers, workspace }) =>
        readers === 0 && !workspace.hasActiveWork());
      idle.sort((left, right) => left.used - right.used);
      if (!idle.length) throw Object.assign(new Error('All PDFit account workspaces are in use.'), { status: 503 });
      await removeWorkspace(idle[0].workspace.scope.accountId);
    }
    const lease = await registry.acquire(accountId);
    const index = scheduler.forAccount(accountId);
    const pending = (async () => {
      try {
        const owner = await control.query('SELECT 1 FROM pdfit_auth_bootstrap WHERE account_id=$1', [accountId]);
        const workspace = await createAccountWorkspace(lease.scope, config.booksRootName,
          config.maximumUpload, index, owner.rowCount === 1,
          // Shared PDFs are files beside the database. A guest has none of them and must not publish grants for files it alone holds.
          config.remoteDatabase ? undefined : bookSharing);
        const refresh = createPrivateSourceSync(workspace);
        if (backgroundTasks) index.register({
          type: 'private-metadata-sync',
          script: new URL('./shared-folders/refresh.worker.js', import.meta.url), timeoutMs: 5000,
          async plan() {
            await Promise.all([refresh(), bookSharing.store.refreshIncoming(accountId)]);
            return [];
          },
        });
        const tokens = tokenSettings(lease.scope.pool, accountId, secrets.secret);
        return { workspace, tokens, release: lease.release, readers: 1, used: Date.now() };
      } catch (error) {
        workspaces.delete(accountId);
        await index.stop();
        lease.release();
        throw error;
      }
    })();
    workspaces.set(accountId, pending);
    return pending;
  });
  workspaceMutation = operation.catch(() => {});
  return operation;
}

scheduler.start();

// Mount the owner on startup so periodic indexing and registration scans can run before login.
async function mountOwner() {
  const owner = await control.query<{ account_id: string }>(
    "SELECT b.account_id FROM pdfit_auth_bootstrap b JOIN pdfit_account_databases d ON d.account_id = b.account_id::text WHERE d.state = 'ready'",
  );
  if (owner.rows.length === 1) {
    const mounted = await workspaceFor(owner.rows[0].account_id);
    mounted.readers--;
  }
}
if (backgroundTasks) {
  void mountOwner().catch(() => console.warn('[pdfit] Owner workspace will be restored on the next access.'));
} else console.log('[pdfit] background tasks are off: on-demand work only');

const browsers = new Map([config.baseURL, ...config.trustedOrigins].map((value) => {
  const url = new URL(value);
  return [url.host, url.origin];
}));
const publicBrand = new Set(['/favicon.ico', '/brand/pdfit-favicon.png', '/brand/pdfit-logo-light.png', '/brand/pdfit-logo-dark.png']);
const publicAssets = /^\/(?:assets|viewer\/assets)\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/;
const isApi = (pathname: string) => /^\/api(?:\/|$)/i.test(pathname);
const safeMethod = (method: string) => method === 'GET' || method === 'HEAD';
function statusFor(error: unknown): number {
  if (error && typeof error === 'object' && 'status' in error && error.status === 503) return 503;
  return 500;
}

const app = createPdfitServer({
  commonRouters: [], staticDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  logLabel: 'pdfit', defaultMiddlewareEnabled: false,
  configureApp(server) {
    server.disable('x-powered-by');
    server.use((req, res, next) => {
      if (!acceptsHost(req.headers.host, req.url, browsers)) { res.status(421).end(); return; }
      next();
    });
    server.get('/health', (_req, res) => { res.json({ ok: true, service: 'pdfit' }); });
    server.get(/^\/stickers\/(catalog\.json|public-[a-f0-9]{64}\.png)$/, (req, res) => {
      res.set('X-Content-Type-Options', 'nosniff');
      res.sendFile(req.params[0], { root: path.join(config.state, 'public-stickers'), maxAge: 60000 },
        error => { if (error && !res.headersSent) res.sendStatus(404); });
    });
    server.use(traceReader);
    server.use(LIBRARY_API, libraryRouter({
      secret: secrets.secret, acquire: registry.acquire,
      async open(accountId, tokenId, res) {
        const mounted = await workspaceFor(accountId);
        if (trackWorkspaceRequest(accountId, mounted, res, 'api:' + tokenId)) return mounted.workspace.router;
      },
    }));
    server.use((req, res, next) => {
      if (/^Bearer +pdfit_/i.test(req.get('authorization') ?? '')) { res.sendStatus(403); return; }
      next();
    });
    auth.mount(server);
    server.get(/^\/post\/[0-9a-f-]{36}$/, (_req, res, next) => {
      res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'; object-src 'none'" });
      res.sendFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../index.html'), error => { if (error) next(error); });
    });
    server.all('/api/posts/:id/:image?', express.json({ limit: '16kb' }), (req, res, next) => {
      res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin' });
      const { id, image } = req.params;
      const board = postBoard(id);
      if (!board || !/^[0-9a-f-]+$/.test(id)) { res.sendStatus(404); return; }
      if (!safeMethod(req.method) && (req.method !== 'POST' || image || !req.is('application/json') ||
          req.get('origin') !== browsers.get(req.headers.host!))) { res.sendStatus(403); return; }
      void (async () => {
        const owners = await control.query<{ account_id: string }>(
          "SELECT account_id FROM pdfit_account_databases WHERE state='ready' AND left(md5(database_name),8)=$1", [id.slice(0, 8)]);
        const session = await auth.readSession(req, res);
        for (const { account_id } of owners.rows) {
          const lease = await registry.acquire(account_id);
          try {
            const audience = !session ? 'guest' : session.accountId === account_id ? 'owner' : 'member';
            if (await serveCommentPost(lease.scope.pool, { board, id, audience, viaLink: true }, image, req, res)) return;
          } finally { lease.release(); }
        }
        res.sendStatus(404);
      })().catch(next);
    });
    server.use(express.json({ limit: '20mb' }));
    server.use((req, res, next) => {
      if (safeMethod(req.method) && (req.path === '/' || req.path === '/login' || req.path === '/pdfit-cache.js' || req.path === '/index.html' ||
          publicBrand.has(req.path) || publicAssets.test(req.path))) {
        if (!publicAssets.test(req.path)) res.set('Cache-Control', 'no-store');
        next();
        return;
      }
      void (async () => {
        protectAccountCache(req, res);
        const session = await auth.readSession(req, res);
        readerMark('session');
        const api = isApi(req.path);
        if (!session) {
          if (api || !safeMethod(req.method)) res.status(401).json({ error: 'AUTH_REQUIRED' });
          else if (req.originalUrl.startsWith('/') && !req.originalUrl.startsWith('//')) {
            res.redirect(303, '/login?returnTo=' + encodeURIComponent(req.originalUrl));
          } else res.redirect(303, '/login');
          return;
        }
        const expected = req.get('X-Pdfit-Account');
        const urlScope = req.query.pdfitAccount;
        if ((expected && expected !== session.accountId) || (urlScope !== undefined && urlScope !== session.accountId) ||
            (api && !safeMethod(req.method) && expected !== session.accountId)) {
          res.status(409).json({ error: 'ACCOUNT_MISMATCH' }); return;
        }
        if (!api) { next(); return; }
        if (!safeMethod(req.method) && req.get('origin') !== browsers.get(req.headers.host!)) {
          res.status(403).end(); return;
        }
        const mounted = await workspaceFor(session.accountId);
        readerMark('workspace');
        if (!trackWorkspaceRequest(session.accountId, mounted, res, session.sessionId)) return;
        if (req.path.toLowerCase().startsWith(TOKEN_PATH)) mounted.tokens(req, res, next);
        else if (!res.destroyed) mounted.workspace.router(req, res, next);
      })().catch((error: unknown) => {
        console.error('[pdfit account]', error instanceof Error ? error.message : 'operation failed');
        if (!res.headersSent) res.status(statusFor(error)).json({ error: 'ACCOUNT_UNAVAILABLE' });
        else res.destroy();
      });
    });
  },
});
const listening = () => console.log('[pdfit] account runtime listening on port ' + config.port);
const http = createServer(app);
if (config.listenHost) http.listen(config.port, config.listenHost, listening);
else http.listen(config.port, listening);
