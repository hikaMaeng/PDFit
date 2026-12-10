import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { createPdfitServer, createPdfitTaskScheduler, readPdfitTaskSchedulerEnvironment } from '@pdfit/pdfit/server';
import { createFreeAuth } from './auth/index.js';
import { createAccountScopeRegistry, type AccountMountGrant } from './accounts/index.js';
import { createSharedFolderJournal } from './shared-folders/index.js';
import { accountMaintenance } from './runtime/maintenanceClient.js';
import { createAccountWorkspace } from './runtime/workspace.js';
import { createPhysicalSourceSync } from './runtime/sourceSync.js';
import { ACCOUNT_DATABASE, AUTH_ROLE, JOURNAL_ROLE, LOCAL_MOUNT, accountRuntimeConfig, readRuntimeSecrets } from './runtime/config.js';

const config = accountRuntimeConfig();
const secrets = await readRuntimeSecrets(config.runtimeFile);
const connection = { host: '127.0.0.1', port: config.pgPort };
const control = new Pool({ ...connection, database: ACCOUNT_DATABASE, user: AUTH_ROLE, password: secrets.authPassword, max: 8 });
const journalPool = new Pool({ ...connection, database: ACCOUNT_DATABASE, user: JOURNAL_ROLE, password: secrets.journalPassword, max: 4 });
for (const pool of [control, journalPool]) pool.on('error', (error) => console.error('[pdfit] database pool', error.message));
const registry = createAccountScopeRegistry({
  control, connection, secret: secrets.secret, accountsRoot: config.accountsRoot, maxActiveAccounts: 12,
});
const schedulerOptions = readPdfitTaskSchedulerEnvironment(process.env);
const scheduler = createPdfitTaskScheduler(schedulerOptions);
type Workspace = Awaited<ReturnType<typeof createAccountWorkspace>>;
interface MountedWorkspace {
  workspace: Workspace;
  grant: AccountMountGrant | null;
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

async function removeWorkspace(accountId: string) {
  const entry = workspaces.get(accountId);
  if (!entry) return;
  workspaces.delete(accountId);
  const mounted = await entry.catch(() => null);
  if (!mounted) return;
  hardClose(accountId);
  try {
    await mounted.workspace.scheduler.stop();
    await mounted.workspace.assembly.closePdfCache();
  } finally {
    mounted.workspace.memoryCache.dispose();
    mounted.release();
  }
}

const options = {
  pool: control, baseURL: config.baseURL, trustedOrigins: config.trustedOrigins, secret: secrets.secret,
  isAccountReady: registry.isReady,
  provisionAccount: async (id: string) => {
    const pendingOwner = await control.query('SELECT 1 FROM pdfit_auth_bootstrap WHERE account_id=$1', [id]);
    if (pendingOwner.rowCount) throw new Error('The installation owner data is still being prepared.');
    await accountMaintenance(config.socketPath, 'provision', id);
  },
  beginAccountDeletion: (id: string) => accountMaintenance(config.socketPath, 'begin-deletion', id),
  deleteAccount: async (id: string) => {
    await removeWorkspace(id);
    await accountMaintenance(config.socketPath, 'delete', id);
  },
  onSessionsRevoked: ({ accountId, onlySessionId }: { accountId: string; onlySessionId?: string }) => hardClose(accountId, onlySessionId),
  isRegistrationOpen: async () => !config.requireOwnerBootstrap ||
    (await control.query("SELECT 1 FROM pdfit_auth_bootstrap b JOIN pdfit_account_databases d ON d.account_id = b.account_id::text WHERE d.state IN ('ready','deleting','deleted')")).rowCount === 1,
};
const auth = await createFreeAuth(options);

function workspaceFor(accountId: string): Promise<MountedWorkspace> {
  const operation = workspaceMutation.then(async () => {
    const grant = await registry.getMount(accountId, LOCAL_MOUNT);
    const current = await workspaces.get(accountId);
    if (current?.grant?.prefix === grant?.prefix && current?.grant?.writable === grant?.writable && current) {
      current.used = Date.now();
      current.readers++;
      return current;
    }
    if (current) await removeWorkspace(accountId);
    if (workspaces.size >= 8) {
      const idle = (await Promise.all([...workspaces.values()])).filter(({ readers }) => readers === 0);
      idle.sort((left, right) => left.used - right.used);
      if (!idle.length) throw Object.assign(new Error('All PDFit account workspaces are in use.'), { status: 503 });
      await removeWorkspace(idle[0].workspace.scope.accountId);
    }
    const lease = await registry.acquire(accountId);
    const index = scheduler.forAccount(accountId);
    const pending = (async () => {
      try {
        const owner = await control.query('SELECT 1 FROM pdfit_auth_bootstrap WHERE account_id=$1', [accountId]);
        let booksRoot = lease.scope.booksRoot;
        if (grant) {
          const root = await realpath(config.booksRoot);
          booksRoot = await realpath(path.join(root, grant.prefix));
          if (booksRoot !== root && !booksRoot.startsWith(root + path.sep)) throw new Error('Invalid account library root.');
        } else {
          await mkdir(booksRoot, { recursive: true });
        }
        const workspace = await createAccountWorkspace(lease.scope, booksRoot, config.booksRootName,
          config.maximumUpload, index, owner.rowCount === 1, grant ? sourceSync.physicalWriteCompleted : undefined);
        return { workspace, grant, release: lease.release, readers: 1, used: Date.now() };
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

const sourceSync = createPhysicalSourceSync(config.booksRoot, config.booksRootName,
  createSharedFolderJournal(journalPool), async () => {
    const grants = await registry.listAccountsForMount(LOCAL_MOUNT);
    const accounts: Array<{ workspace: Workspace; grant: AccountMountGrant; release(): void }> = [];
    for (const grant of grants) {
      // Inactive accounts replay the journal the next time their workspace is acquired.
      const active = await workspaces.get(grant.accountId);
      if (!active || active.grant?.prefix !== grant.prefix) continue;
      active.readers++;
      accounts.push({ workspace: active.workspace, grant, release: () => { active.readers--; } });
    }
    return accounts;
  },
);
const periodic = new URL('./shared-folders/refresh.worker.js', import.meta.url);
scheduler.register({
  type: 'physical-source-reconcile', script: periodic, timeoutMs: 5000,
  async plan() { await sourceSync.refresh(); return []; },
});
scheduler.start();

const browsers = new Map([config.baseURL, ...config.trustedOrigins].map((value) => {
  const url = new URL(value);
  return [url.host, url.origin];
}));
const publicAssets = /^\/(?:assets|viewer\/assets)\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/;
const isApi = (pathname: string) => /^\/api(?:\/|$)/i.test(pathname);
const safeMethod = (method: string) => method === 'GET' || method === 'HEAD';
function fileWrite(request: Request) {
  if (safeMethod(request.method)) return false;
  const pathname = request.path.toLowerCase().replace(/\/$/, '');
  if (pathname !== '/api/folders' && !pathname.startsWith('/api/folders/')) return false;
  if (request.method === 'POST' && pathname === '/api/folders/refresh') return false;
  return request.method !== 'PATCH' || !/^\/api\/folders\/[^/]+\/color$/.test(pathname);
}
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
    auth.mount(server);
    server.use(express.json({ limit: '20mb' }));
    server.use((req, res, next) => {
      if (safeMethod(req.method) && (req.path === '/' || req.path === '/login' || req.path === '/index.html' ||
          (req.path === '/favicon.ico' || req.path === '/brand/pdfit-favicon.png') || publicAssets.test(req.path))) {
        if (!publicAssets.test(req.path)) res.set('Cache-Control', 'no-store');
        next();
        return;
      }
      void (async () => {
        res.set('Cache-Control', 'private, no-store');
        // Shared routers can use public thumbnail caching. Account responses always require a fresh authorization check.
        const setHeader = res.setHeader.bind(res);
        res.setHeader = (name, value) => setHeader(name,
          name.toLowerCase() === 'cache-control' ? 'private, no-store' : value);
        const session = await auth.readSession(req, res);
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
        if (res.destroyed) { mounted.readers--; return; }
        const streams = inflight.get(session.accountId) ?? new Set();
        inflight.set(session.accountId, streams);
        const entry = { response: res, sessionId: session.sessionId };
        streams.add(entry);
        const release = () => {
          if (!streams.delete(entry)) return;
          mounted.readers--;
          if (!streams.size) inflight.delete(session.accountId);
        };
        res.once('finish', release);
        res.once('close', release);
        if (mounted.grant) {
          await sourceSync.ensureScanned();
          await sourceSync.apply(mounted.workspace, mounted.grant);
          if (/^\/api\/folders\/refresh\/?$/i.test(req.path) && req.method === 'POST') await sourceSync.refresh();
        }
        if (mounted.grant && fileWrite(req)) {
          if (!mounted.grant.writable) { res.status(403).end(); return; }
          await sourceSync.write((reconcile) => {
            reconcile(() => res.statusCode < 400);
            return new Promise<void>((resolve) => {
              if (res.destroyed) { resolve(); return; }
              res.once('close', resolve);
              res.once('finish', resolve);
              mounted.workspace.router(req, res, next);
            });
          });
          return;
        }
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
