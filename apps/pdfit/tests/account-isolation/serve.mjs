import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import pg from 'pg';
import { createFreeAuth, migrateFreeAuth } from '../../dist/server/auth/index.js';
import { AccountScopeUnavailableError, createAccountDatabaseProvisioner, createAccountScopeRegistry } from '../../dist/server/accounts/index.js';
import { createSharedFolderJournal, initializeSharedFileProjection } from '../../dist/server/shared-folders/index.js';
import { createSharedPdfSource } from '../../dist/server/shared-folders/source.js';
import { createAccountLibrary, SharedSourceForbiddenError } from '../../dist/server/shared-folders/accountLibrary.js';
import { createJournalFixturePool, startPostgresFixture } from './pg-fixture.mjs';

const folder = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.argv[2]);
if (!Number.isSafeInteger(port) || port < 10000 || port > 59999) throw new Error('Provide a loopback fixture port.');
const baseURL = 'http://127.0.0.1:' + port;
const temp = await mkdtemp(path.join(tmpdir(), 'pdfit-account-proof-'));
const books = path.join(temp, 'books');
const mail = path.join(temp, 'mail');
let postgres, authPool, journalPool, registry, server;
let startup;
let cleaned = false;

async function shutdown() {
  if (cleaned) return;
  cleaned = true;
  if (server?.listening) {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
  try {
    if (registry) await registry.close();
    if (authPool) await authPool.end();
    if (journalPool) await journalPool.end();
  } finally {
    try {
      if (postgres) await postgres.close();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
}

async function run() {
  await mkdir(books);
  await mkdir(mail);
  await writeFile(path.join(books, 'initial.pdf'), '%PDF-1.7\n% isolation fixture\n%%EOF\n');
  postgres = await startPostgresFixture();
  const { pool, database, connection, connectAdmin } = postgres;
  const secret = randomBytes(48).toString('hex');
  const role = 'proof_auth';
  const rolePassword = randomBytes(24).toString('hex');
  await pool.query('CREATE ROLE ' + role + ' LOGIN PASSWORD ' + pg.escapeLiteral(rolePassword));
  await pool.query('GRANT CONNECT ON DATABASE ' + pg.escapeIdentifier(database) + ' TO ' + role);
  await pool.query('GRANT USAGE ON SCHEMA public TO ' + role);
  authPool = new pg.Pool({ ...connection, database, user: role, password: rolePassword, max: 6 });
  const grants = new Map();
  const rootId = 'shared-proof';
  const options = {
    pool: authPool, baseURL, secret,
    async isAccountReady(accountId) {
      try { await registry.get(accountId); return true; }
      catch (error) {
        if (error instanceof AccountScopeUnavailableError && error.code === 'NOT_READY') return false;
        throw error;
      }
    },
    async provisionAccount(accountId) {
      await provisioner.provision(accountId);
      grants.set(accountId, { prefix: '', writable: true });
    },
    async sendSignupCode(email, otp) {
      const key = createHash('sha256').update(email).digest('hex');
      await writeFile(path.join(mail, key + '.txt'), otp, { mode: 0o600 });
    },
  };
  await migrateFreeAuth(options, pool);
  await pool.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ' + role);
  await pool.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ' + role);
  const provisioner = createAccountDatabaseProvisioner({
    admin: pool, secret, connectAdmin, controlRole: role,
    initializeAccount: initializeSharedFileProjection,
  });
  await provisioner.initialize();
  registry = createAccountScopeRegistry({
    control: authPool, connection, secret,
    cacheRoot: path.join(temp, 'cache'), assetsRoot: path.join(temp, 'assets'),
  });
  await createSharedFolderJournal(pool).initialize();
  journalPool = await createJournalFixturePool(postgres);
  const journal = createSharedFolderJournal(journalPool);
  const source = await createSharedPdfSource(rootId, books, journal);
  await source.refresh();
  const library = createAccountLibrary({
    rootId, journal, accountScope: registry.get, grantFor: async (id) => grants.get(id) ?? null,
  });
  const auth = await createFreeAuth(options);

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers.host !== '127.0.0.1:' + port || (req.method === 'POST' && req.headers.origin !== baseURL)) {
      res.status(403).end();
      return;
    }
    next();
  });
  auth.mount(app);
  app.get('/', (_req, res) => res.sendFile(path.join(folder, 'browser.html')));
  app.get('/browser.mjs', (_req, res) => res.type('text/javascript').sendFile(path.join(folder, 'browser.mjs')));
  app.use('/proof', express.json({ limit: '8kb' }), (req, res, next) => {
    auth.readSession(req, res).then((session) => {
      if (!session) { res.status(401).end(); return; }
      if (session.accountId !== req.get('x-pdfit-account')) { res.status(409).end(); return; }
      res.locals.accountId = session.accountId;
      next();
    }).catch(next);
  });
  function handle(action) {
    return (req, res, next) => Promise.resolve(action(req, res, res.locals.accountId)).catch(next);
  }
  const cacheKey = 'same-reader-cache-key';
  app.get('/proof', handle(async (_req, res, accountId) => {
    const result = await library.read(accountId, cacheKey);
    res.json({ files: result.files, cache: result.cache?.toString('utf8') ?? null });
  }));
  app.post('/proof/cache', handle(async (req, res, accountId) => {
    if (typeof req.body.value !== 'string' || req.body.value.length > 300) { res.status(400).end(); return; }
    await library.writeCache(accountId, cacheKey, Buffer.from(req.body.value));
    res.status(204).end();
  }));
  app.post('/proof/label', handle(async (req, res, accountId) => {
    if (typeof req.body.path !== 'string' || typeof req.body.label !== 'string') { res.status(400).end(); return; }
    const changed = await library.setLabel(accountId, req.body.path, req.body.label);
    res.status(changed ? 204 : 404).end();
  }));
  app.post('/proof/source', handle(async (req, res, accountId) => {
    const { path: file, action } = req.body;
    if (typeof file !== 'string' || !/^[a-zA-Z0-9_-]{1,64}\.pdf$/.test(file)
      || !['add', 'delete'].includes(action)) { res.status(400).end(); return; }
    await source.change(async (root) => {
      await library.authorizeSourceWrite(accountId, file);
      const target = path.join(root, file);
      if (action === 'add') {
        await writeFile(target, '%PDF-1.7\n% ' + randomBytes(8).toString('hex') + '\n%%EOF\n', { flag: 'wx' });
      } else {
        await rm(target);
      }
    });
    res.status(204).end();
  }));
  app.post('/proof/refresh', handle(async (_req, res) => {
    await source.refresh();
    res.status(204).end();
  }));
  app.use((error, _req, res, _next) => {
    if (error instanceof SharedSourceForbiddenError) { res.status(403).end(); return; }
    if (error instanceof TypeError) { res.status(400).end(); return; }
    if (error?.code === 'EEXIST') { res.status(422).end(); return; }
    if (error?.code === 'ENOENT') { res.status(404).end(); return; }
    console.error('[account proof]', error.message);
    res.status(500).end();
  });
  server = app.listen(port, '127.0.0.1');
  await once(server, 'listening');
  console.log(JSON.stringify({ url: baseURL, mailDirectory: mail, sharedDirectory: books, container: postgres.name }));
}

for (const signal of ['SIGINT', 'SIGTERM', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])]) {
  process.once(signal, () => {
    startup.catch(() => {}).then(shutdown).catch(() => { process.exitCode = 1; });
  });
}
startup = run();
try {
  await startup;
} catch (error) {
  await shutdown();
  throw error;
}