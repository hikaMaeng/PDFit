import { randomBytes, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import express from 'express';
import type { PoolClient } from 'pg';
import { revokeFreeDriveGrants } from '@pdfit/pdfit/server';
import { DEFAULT_FREE_DRIVE_BRIDGE_ORIGIN } from '@pdfit/pdfit/common/protocol/free-drive';
import { accountDeletion } from '../accounts/deletion.js';
import { registerSharingCleanup } from '../book-sharing/deletion.js';
import { escapeIdentifier, escapeLiteral, Pool } from 'pg';
import { bootstrapFreeAuthAccount, completeFreeAuthDeletion, migrateFreeAuth, type FreeAuthOptions } from '../auth/index.js';
import { createAccountDatabaseProvisioner, createAccountScopeRegistry } from '../accounts/index.js';
import { databaseIdentity } from '../accounts/identity.js';
import { createSharedFolderJournal, initializeSharedFileProjection } from '../shared-folders/index.js';
import { catalogKey, nativeSchemaDigest, registerSchemaCleanup, schemaReceipt, upgradeBatch, upgradeIfChanged } from './schemaCache.js';
import { initializeAccountSchema } from './accountSchema.js';
import { ACCOUNT_DATABASE, AUTH_ROLE, JOURNAL_ROLE, accountRuntimeConfig, readRuntimeSecrets } from './config.js';
import { ensureBookRootLayout } from './bookRootLayout.js';
import { copyVerifiedBookRootTree, migrateBookRootFiles } from './bookRootMigration.js';
import { initializeBookSharingControl, sharingControlTables } from '../book-sharing/schema.js';
import { cleanSharingStorage } from '../book-sharing/store.js';
import { acceptsMaintenanceToken } from './maintenanceClient.js';

const exec = promisify(execFile);
const controlTables = ['pdfit_account_databases', 'pdfit_account_mounts'];
const journalTables = ['shared_folder_roots', 'shared_folder_operations', 'shared_folder_changes'];

async function bootstrapSecrets(file: string) {
  try {
    const handle = await open(file, 'wx', 0o640);
    await handle.writeFile(JSON.stringify({
      secret: randomBytes(32).toString('hex'),
      authPassword: randomBytes(32).toString('hex'),
      journalPassword: randomBytes(32).toString('hex'),
    }));
    await handle.sync();
    await handle.close();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return readRuntimeSecrets(file);
}

export async function createMaintenance() {
  const config = accountRuntimeConfig();
  const secrets = await bootstrapSecrets(config.runtimeFile);
  const passwordFile = process.env.PDFIT_POSTGRES_ADMIN_PASSWORD_FILE;
  const adminPassword = passwordFile ? (await readFile(passwordFile, 'utf8')).trim() : undefined;
  if (passwordFile && (!adminPassword || adminPassword.length < 32 || /[\r\n]/.test(adminPassword))) {
    throw new Error('Invalid PostgreSQL maintenance password file.');
  }
  const adminConnection = { host: passwordFile ? '127.0.0.1' : process.env.PDFIT_POSTGRES_SOCKET ?? '/var/run/postgresql',
    port: config.pgPort, user: 'postgres', password: adminPassword };
  const adminPool = (database: string) => new Pool({ ...adminConnection, database, max: 4, connectionTimeoutMillis: 5000 });
  const base = adminPool('postgres');
  try {
    for (const [role, password] of [[AUTH_ROLE, secrets.authPassword], [JOURNAL_ROLE, secrets.journalPassword]]) {
      const existing = await base.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role]);
      if (!existing.rowCount) {
        await base.query('CREATE ROLE ' + escapeIdentifier(role) + ' LOGIN PASSWORD ' + escapeLiteral(password));
      }
    }
    if (!(await base.query('SELECT 1 FROM pg_database WHERE datname=$1', [ACCOUNT_DATABASE])).rowCount) {
      await base.query('CREATE DATABASE ' + escapeIdentifier(ACCOUNT_DATABASE) + ' TEMPLATE template0');
    }
    await base.query('REVOKE ALL ON DATABASE ' + escapeIdentifier(ACCOUNT_DATABASE) + ' FROM PUBLIC');
    await base.query('GRANT CONNECT ON DATABASE ' + escapeIdentifier(ACCOUNT_DATABASE) + ' TO ' + AUTH_ROLE + ', ' + JOURNAL_ROLE);
  } finally {
    await base.end();
  }

  const control = adminPool(ACCOUNT_DATABASE);
  const safeStorage = createAccountScopeRegistry({
    control, connection: { host: '127.0.0.1', port: config.pgPort }, secret: secrets.secret,
    accountsRoot: config.accountsRoot, bookVolumeRoot: config.booksRoot, generatedRoot: config.generatedRoot,
  });
  const prepareStorage = async (accountId: string) => {
    const storage = await safeStorage.prepareStorage(accountId);
    if (process.platform !== 'win32') await chmod(storage.accountRoot, 0o2770);
    const pdfCache = path.join(storage.cacheRoot, 'pdf-files');
    await mkdir(pdfCache, { mode: 0o2770, recursive: true });
    const pdfCacheInfo = await lstat(pdfCache);
    if (!pdfCacheInfo.isDirectory() || pdfCacheInfo.isSymbolicLink()) throw new Error('Invalid PDF cache directory.');
    return storage.assetsRoot;
  };
  const applySchema = async (pool: Pool, assetsRoot: string) => {
    await initializeAccountSchema(pool, assetsRoot);
    await initializeSharedFileProjection(pool);
  };
  const beforeIdentity = accountDeletion<{ accountId: string; control: PoolClient }>();
  registerSharingCleanup(beforeIdentity, path.join(config.state, 'shared-pdfs'));
  const beforeDatabase = accountDeletion<{ accountId: string; tenant: PoolClient }>();
  beforeDatabase.register('free-drive', ({ tenant }) => revokeFreeDriveGrants(tenant,
    process.env.PDFIT_FREE_DRIVE_BRIDGE_ORIGIN || DEFAULT_FREE_DRIVE_BRIDGE_ORIGIN));
  const beforeComplete = accountDeletion<{ accountId: string }>();
  registerSchemaCleanup(beforeComplete, config.runtimeFile);
  const provisioner = createAccountDatabaseProvisioner({
    beforeIdentityRemoval: beforeIdentity.run, beforeDatabaseRemoval: beforeDatabase.run,
    admin: control, secret: secrets.secret, connectAdmin: adminPool,
    controlRole: AUTH_ROLE, protectedDatabases: [config.legacyDatabase], allowTenantSchemaCreate: true, allowTenantTempTables: true,
    grantLegacyBookRoot: false,
    initializeAccount: async (pool, accountId) => applySchema(pool, await prepareStorage(accountId)),
  });

  const authOptions: FreeAuthOptions = {
    pool: control, baseURL: config.baseURL, trustedOrigins: config.trustedOrigins, secret: secrets.secret,
    provisionAccount: provisioner.provision, isAccountReady: safeStorage.isReady,
  };
  await provisioner.initialize();
  await migrateFreeAuth(authOptions, control);
  await initializeBookSharingControl(control);
  await control.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ' + sharingControlTables.map(escapeIdentifier).join(', ') + ' TO ' + AUTH_ROLE);
  await createSharedFolderJournal(control).initialize();
  await control.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  await control.query('GRANT USAGE ON SCHEMA public TO ' + JOURNAL_ROLE);
  await control.query('GRANT SELECT, INSERT, UPDATE ON ' + journalTables.join(', ') + ' TO ' + JOURNAL_ROLE);
  const tables = await control.query<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname='public' AND left(tablename, 11) = 'pdfit_auth_'",
  );
  for (const { tablename } of tables.rows) {
    await control.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ' + escapeIdentifier(tablename) + ' TO ' + AUTH_ROLE);
  }
  await control.query('GRANT SELECT ON ' + controlTables.map(escapeIdentifier).join(', ') + ' TO ' + AUTH_ROLE);

  async function deleteAccount(accountId: string) {
    const identity = await control.query('SELECT FROM pdfit_auth_user WHERE id=$1', [accountId]);
    if (identity.rowCount) throw new Error('Account identity removal has not finished.');
    await provisioner.deleteAccount(accountId, async () => {
      await beforeComplete.run({ accountId });
      const storage = await safeStorage.prepareStorage(accountId);
      const expected = path.relative(config.accountsRoot, storage.accountRoot);
      if (!/^pdfit_a_[0-9a-f]{40}$/.test(expected)) throw new Error('Deletion escaped account storage.');
      const generated = path.dirname(storage.assetsRoot);
      if (path.relative(generated, path.join(config.generatedRoot ?? path.join(config.booksRoot, '.pdfit-data'), expected))) {
        throw new Error('Deletion escaped generated assets.');
      }
      if (!path.relative(generated, storage.booksRoot) || !path.relative(storage.accountRoot, storage.booksRoot)) {
        throw new Error('Account storage overlaps the original PDF directory.');
      }
      await rm(generated, { recursive: true, force: true });
      await rm(storage.accountRoot, { recursive: true, force: true });
    });
  }

  async function upgradeExisting() {
    const accounts = await control.query<{ account_id: string; database_name: string; runtime_role: string; state: string }>(
      "SELECT account_id, database_name, runtime_role, state FROM pdfit_account_databases WHERE state IN ('ready','deleting')",
    );
    for (const { account_id, state } of accounts.rows) {
      if (state !== 'deleting') continue;
      try {
        await provisioner.beginDeletion(account_id);
        await completeFreeAuthDeletion(authOptions, account_id);
        await deleteAccount(account_id);
      } catch {
        // A disconnected bridge or a locked file must not block unrelated users.
        console.error('[maintenance] Account still deleting. Cleanup will retry at startup.');
      }
    }
    const digest = await nativeSchemaDigest();
    let migrated = 0;
    const ready = accounts.rows.filter(row => row.state === 'ready');
    await upgradeBatch(ready, async ({ account_id, database_name, runtime_role }) => {
      const assets = await prepareStorage(account_id);
      const db = adminPool(database_name);
      try {
        const upgrade = async () => {
          await applySchema(db, assets);
          const role = escapeIdentifier(runtime_role);
          await db.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ' + role);
          await db.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ' + role);
          migrated++;
        };
        if (!digest) return await upgrade();
        const file = schemaReceipt(config.runtimeFile, account_id);
        await upgradeIfChanged(file, () => catalogKey(db, [digest, account_id, database_name, runtime_role, assets]), upgrade);
      } finally {
        await db.end();
      }
    });
    console.log('[maintenance] account schemas checked=' + ready.length + ' upgraded=' + migrated);
  }

  async function bootstrapOwner(email: string, password?: string, migrate = false) {
    const provisionAccount = migrate ? async (accountId: string) => {
      // Reuse the first complete archive until activation has succeeded. The original database is never dropped.
      const archivePath = path.join(config.state, 'config', 'legacy-books.dump');
      try {
        await lstat(archivePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const pending = archivePath + '.partial';
        await exec('pg_dump', ['--host', adminConnection.host, '--port', String(config.pgPort), '--username', 'postgres',
          '--format=custom', '--file', pending, '--dbname', config.legacyDatabase],
          { env: { ...process.env, ...(adminPassword && { PGPASSWORD: adminPassword }) } });
        const { rename } = await import('node:fs/promises');
        await chmod(pending, 0o600);
        await rename(pending, archivePath);
      }
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(archivePath)) hash.update(chunk);
      await provisioner.provisionLegacy(accountId, {
        archivePath, sha256: hash.digest('hex'),
        connection: adminConnection,
        beforeActivate: async () => {
          const directory = databaseIdentity(accountId, secrets.secret).database;
          const stateDirectory = path.join(config.state, 'config', 'legacy-owner-book-root');
          await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
          await migrateBookRootFiles({
            booksRoot: config.booksRoot, stateDirectory, legacyOwnerDirectory: directory,
            accounts: [{ directory, legacyBooks: path.join(config.accountsRoot, directory, 'books') }],
          });
          const scope = await safeStorage.prepareStorage(accountId);
          await Promise.all(['bookmarks', 'thumbnails', 'ocr', 'speech-audio'].map(async (name) => {
            const source = path.join(config.legacyDirectory, name);
            try {
              const entry = await lstat(source);
              if (!entry.isDirectory()) return;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
              throw error;
            }
            await copyVerifiedBookRootTree(source, path.join(scope.assetsRoot, name));
          }));
        },
      });
    } : provisioner.provision;
    const owner = await bootstrapFreeAuthAccount(authOptions, { email, password, allowInitialShortPassword: migrate, provisionAccount });
    if (owner.retired) throw new Error('The installation owner account has been retired.');
    if (migrate) {
      const recorded = await control.query('SELECT 1 FROM pdfit_legacy_owner WHERE account_id=$1', [owner.accountId]);
      if (recorded.rowCount !== 1) throw new Error('Existing account was not provisioned from the legacy database.');
    }
    return owner;
  }

  const migrateLibrary = (relocateFrom?: string) => ensureBookRootLayout(control, config, secrets.secret,
    adminPool, safeStorage.prepareStorage, relocateFrom);

  return { config, provisioner, upgradeExisting, bootstrapOwner, migrateLibrary, deleteAccount,
    authorizeMaintenance: (token: string | undefined) => acceptsMaintenanceToken(secrets.secret, token),
    cleanBookSharingStorage: () => cleanSharingStorage(control, path.join(config.state, 'shared-pdfs')),
    close: async () => { await safeStorage.close(); await control.end(); } };
}

export async function prepareAccounts(service: Awaited<ReturnType<typeof createMaintenance>>) {
  await service.migrateLibrary();
  await service.upgradeExisting();
  await service.cleanBookSharingStorage().catch((error: unknown) => {
    console.warn('[book sharing] Startup could not finish PDF cleanup.', error instanceof Error ? error.message : '');
  });
}

export async function launchMaintenance() {
  const service = await createMaintenance();
  if (service.config.jobDirectory) throw new Error('Account jobs cannot start a maintenance listener.');
  await prepareAccounts(service);
  const app = express();
  if (service.config.maintenancePort) app.use((req, res, next) => {
    if (!service.authorizeMaintenance(req.get('X-Pdfit-Maintenance'))) { res.sendStatus(403); return; }
    next();
  });
  app.use(express.json({ limit: '1kb' }));
  app.post('/:action', async (req, res) => {
    const id: unknown = req.body?.accountId;
    if (typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
      res.status(400).end(); return;
    }
    try {
      switch (req.params.action) {
        case 'provision': await service.provisioner.provision(id); break;
        case 'begin-deletion': await service.provisioner.beginDeletion(id); break;
        case 'delete': await service.deleteAccount(id); break;
        default: { res.status(404).end(); return; }
      }
      res.status(204).end();
    } catch (error) {
      console.error('[pdfit maintenance]', req.params.action, error instanceof Error ? error.message : 'failed');
      res.status(503).end();
    }
  });
  if (!service.config.maintenancePort) await rm(service.config.socketPath, { force: true });
  const server = service.config.maintenancePort ? app.listen(service.config.maintenancePort, '127.0.0.1')
    : app.listen(service.config.socketPath, () => { void chmod(service.config.socketPath, 0o660); });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
    server.close(() => void service.close());
  });
}
