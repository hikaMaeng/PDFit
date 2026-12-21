import 'dotenv/config';
import { protectAccountCache } from './runtime/browserCache.js';
import express, { type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { createPdfitServer, createPdfitTaskScheduler, readPdfitTaskSchedulerEnvironment, STUDY_EDUCATION_MODEL_PATH } from '@pdfit/pdfit/server';
import { createFreeAuth } from './auth/index.js';
import { readSettingsGrants, relayTarget } from './accounts/settings.js';
import { createAccountScopeRegistry } from './accounts/index.js';
import { accountMaintenance } from './runtime/maintenanceClient.js';
import { createAccountWorkspace } from './runtime/workspace.js';
import { readerMark, traceReader } from './runtime/readerTiming.js';
import { createPrivateSourceSync } from './runtime/sourceSync.js';
import { createComicAiRelayRouter } from './runtime/comicAiRelay.js';
import { createBookShareStore } from './book-sharing/store.js';
import { createShareSourceResolver } from './book-sharing/sources.js';
import { ACCOUNT_DATABASE, AUTH_ROLE, accountRuntimeConfig, readRuntimeSecrets } from './runtime/config.js';

const config = accountRuntimeConfig();
const secrets = await readRuntimeSecrets(config.runtimeFile);
const connection = { host: '127.0.0.1', port: config.pgPort };
const control = new Pool({ ...connection, database: ACCOUNT_DATABASE, user: AUTH_ROLE, password: secrets.authPassword, max: 8 });
control.on('error', (error) => console.error('[pdfit] database pool', error.message));
const registry = createAccountScopeRegistry({
  control, connection, secret: secrets.secret, accountsRoot: config.accountsRoot,
  bookVolumeRoot: config.booksRoot, maxActiveAccounts: 12,
});
const schedulerOptions = readPdfitTaskSchedulerEnvironment(process.env);
const scheduler = createPdfitTaskScheduler(schedulerOptions);
type Workspace = Awaited<ReturnType<typeof createAccountWorkspace>>;
interface MountedWorkspace {
  workspace: Workspace;
  release: () => void;
  readers: number;
  used: number;
}
const workspaces = new Map<string, Promise<MountedWorkspace>>();
const inflight = new Map<string, Set<{ response: Response; sessionId: string | null }>>();
let workspaceMutation: Promise<unknown> = Promise.resolve();

function hardClose(accountId: string, session?: string, includeRelay = false) {
  for (const { response, sessionId } of inflight.get(accountId) ?? []) {
    if (sessionId === null ? includeRelay : !session || sessionId === session) response.destroy();
  }
}

function trackWorkspaceRequest(accountId: string, mounted: MountedWorkspace, response: Response, sessionId: string | null) {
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

async function removeWorkspace(accountId: string) {
  const entry = workspaces.get(accountId);
  if (!entry) return;
  workspaces.delete(accountId);
  const mounted = await entry.catch(() => null);
  if (!mounted) return;
  hardClose(accountId, undefined, true);
  try {
    await mounted.workspace.scheduler.stop();
    await mounted.workspace.assembly.closePdfCache();
  } finally {
    mounted.workspace.memoryCache.dispose();
    mounted.release();
  }
}

const grants = await readSettingsGrants(config.state);
const options = {
  importBrowserSettings: (id: string) => grants.some(grant => grant.accountId === id),
  pool: control, baseURL: config.baseURL, trustedOrigins: config.trustedOrigins, secret: secrets.secret,
  isAccountReady: registry.isReady,
  provisionAccount: async (id: string) => {
    const pendingOwner = await control.query('SELECT 1 FROM pdfit_auth_bootstrap WHERE account_id=$1', [id]);
    if (pendingOwner.rowCount) throw new Error('The installation owner data is still being prepared.');
    await accountMaintenance(config.socketPath, 'provision', id);
  },
  async beginAccountDeletion(id: string) {
    await accountMaintenance(config.socketPath, 'begin-deletion', id);
    bookSharing.store.invalidate();
  },
  deleteAccount: async (id: string) => {
    await removeWorkspace(id);
    await accountMaintenance(config.socketPath, 'delete', id);
  },
  onSessionsRevoked: ({ accountId, onlySessionId }: { accountId: string; onlySessionId?: string }) => hardClose(accountId, onlySessionId),
  isRegistrationOpen: async () => !config.requireOwnerBootstrap ||
    (await control.query("SELECT 1 FROM pdfit_auth_bootstrap b JOIN pdfit_account_databases d ON d.account_id = b.account_id::text WHERE d.state IN ('ready','deleting','deleted')")).rowCount === 1,
};
const auth = await createFreeAuth(options);
const sharingRoot = path.join(config.state, 'shared-pdfs');
const bookSharing = { root: sharingRoot, store: createBookShareStore(control, {
  resolve: createShareSourceResolver(registry.acquire, config.booksRootName),
}) };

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
        readers === 0 && !workspace.hasActiveBatch());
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
          config.maximumUpload, index, owner.rowCount === 1, bookSharing, grants.find(grant => grant.accountId === accountId));
        const refresh = createPrivateSourceSync(workspace);
        index.register({
          type: 'private-metadata-sync',
          script: new URL('./shared-folders/refresh.worker.js', import.meta.url), timeoutMs: 5000,
          async plan() {
            await Promise.all([refresh(), bookSharing.store.refreshIncoming(accountId)]);
            return [];
          },
        });
        return { workspace, release: lease.release, readers: 1, used: Date.now() };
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

// The CLI can signal a recheck but cannot choose an account or pass work in the notification.
async function restoreOwnerBatch(wake = false) {
  const owner = await control.query<{ account_id: string }>(
    "SELECT b.account_id FROM pdfit_auth_bootstrap b JOIN pdfit_account_databases d ON d.account_id = b.account_id::text WHERE d.state = 'ready'",
  );
  if (owner.rows.length === 1) {
    const mounted = await workspaceFor(owner.rows[0].account_id);
    try {
      if (wake) {
        for (const lane of ['prepare', 'comic']) {
          mounted.workspace.scheduler.submit('study-batch-' + lane, { key: 'next', payload: { lane, batch: null }, priority: 1 });
        }
      }
    } finally { mounted.readers--; }
  }
}
void (async () => {
  const listener = await control.connect();
  listener.on('error', () => {
    console.warn('[study-batch] Command notifications unavailable until restart.');
    listener.release(true);
  });
  listener.on('notification', message => {
    if (message.channel === 'pdfit_owner_batch') {
      void restoreOwnerBatch(true).catch(() => console.warn('[study-batch] Command deferred to next plan.'));
    }
  });
  await listener.query('LISTEN pdfit_owner_batch');
})().catch(() => console.warn('[study-batch] Command notifications unavailable.'));
void restoreOwnerBatch().catch(() => console.warn('[study-batch] Owner workspace will be restored on the next access.'));

const browsers = new Map([config.baseURL, ...config.trustedOrigins].map((value) => {
  const url = new URL(value);
  return [url.host, url.origin];
}));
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
    // The container probe does not use the external browser authority.
    server.get('/health', (_req, res) => { res.json({ ok: true, service: 'pdfit' }); });
    server.use((req, res, next) => {
      if (!req.headers.host || !browsers.has(req.headers.host)) { res.status(421).end(); return; }
      next();
    });
    server.use(traceReader);
    auth.mount(server);
    server.use(STUDY_EDUCATION_MODEL_PATH, createComicAiRelayRouter(process.env.PDFIT_COMICAI_API_TOKEN, (req, res, next) => {
      void (async () => {
        const target = relayTarget(req.body?.selection);
        if (target === null) { res.sendStatus(409); return; }
        let accountId: string;
        if (target) {
          const match = await control.query<{ account_id: string }>(
            "SELECT account_id FROM pdfit_account_databases WHERE database_name=$1 AND state='ready'", [target.database],
          );
          if (match.rows.length !== 1) { res.sendStatus(409); return; }
          accountId = match.rows[0].account_id;
          req.body.selection.connectionVersion = target.revision;
        } else {
          // Jobs submitted before account-aware routing used the installation owner's connection.
          const owner = await control.query<{ account_id: string }>(
            "SELECT b.account_id FROM pdfit_auth_bootstrap b JOIN pdfit_account_databases d ON d.account_id = b.account_id::text WHERE d.state = 'ready'",
          );
          if (owner.rows.length !== 1) { res.sendStatus(503); return; }
          accountId = owner.rows[0].account_id;
        }
        const mounted = await workspaceFor(accountId);
        if (trackWorkspaceRequest(accountId, mounted, res, null)) mounted.workspace.comicAiModelRouter(req, res, next);
      })().catch(next);
    }));
    server.use(express.json({ limit: '20mb' }));
    server.use((req, res, next) => {
      if (safeMethod(req.method) && (req.path === '/' || req.path === '/login' || req.path === '/pdfit-cache.js' || req.path === '/index.html' ||
          (req.path === '/favicon.ico' || req.path === '/brand/pdfit-favicon.png') || publicAssets.test(req.path))) {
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
        if (!res.destroyed) mounted.workspace.router(req, res, next);
      })().catch((error: unknown) => {
        console.error('[pdfit account]', error instanceof Error ? error.message : 'operation failed');
        if (!res.headersSent) res.status(statusFor(error)).json({ error: 'ACCOUNT_UNAVAILABLE' });
        else res.destroy();
      });
    });
  },
});
app.listen(config.port, () => console.log('[pdfit] account runtime listening on port ' + config.port));
