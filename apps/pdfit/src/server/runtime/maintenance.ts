import { randomBytes, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, cp, lstat, mkdir, open, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import express from 'express';
import { escapeIdentifier, escapeLiteral, Pool } from 'pg';
import { bootstrapFreeAuthAccount, completeFreeAuthDeletion, migrateFreeAuth, type FreeAuthOptions } from '../auth/index.js';
import { createAccountDatabaseProvisioner, createAccountScopeRegistry } from '../accounts/index.js';
import { createSharedFolderJournal, initializeSharedFileProjection } from '../shared-folders/index.js';
import { initializeAccountSchema } from './accountSchema.js';
import { ACCOUNT_DATABASE, AUTH_ROLE, JOURNAL_ROLE, LOCAL_MOUNT, accountRuntimeConfig, readRuntimeSecrets } from './config.js';

const exec = promisify(execFile);
const postgresSocket = process.env.PDFIT_POSTGRES_SOCKET ?? '/var/run/postgresql';
const controlTables = ['pdfit_account_databases', 'pdfit_account_mounts'];
const journalTables = ['shared_folder_roots', 'shared_folder_operations', 'shared_folder_changes'];

async function grantImportedStorage(directory: string): Promise<void> {
  await exec('chmod', ['-R', 'u+rwX,g+rwX,o-rwx', directory]);
  await exec('find', [directory, '-type', 'd', '-exec', 'chmod', 'g+s', '{}', '+']);
}

function socketPool(database: string, port: number): Pool {
  return new Pool({ host: postgresSocket, port, database, user: 'postgres', max: 4, connectionTimeoutMillis: 5000 });
}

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
  const base = socketPool('postgres', config.pgPort);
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

  const control = socketPool(ACCOUNT_DATABASE, config.pgPort);
  const safeStorage = createAccountScopeRegistry({
    control, connection: { host: '127.0.0.1', port: config.pgPort }, secret: secrets.secret,
    assetsRoot: config.assetsRoot, cacheRoot: config.cacheRoot,
  });
  const initSchema = async (pool: Pool, accountId: string) => {
    const storage = await safeStorage.prepareStorage(accountId);
    await Promise.all([storage.assetsRoot, storage.cacheRoot, storage.booksRoot].map((dir) => chmod(dir, 0o2770)));
    const pdfCache = path.join(storage.cacheRoot, 'pdf-files');
    await mkdir(pdfCache, { mode: 0o2770, recursive: true });
    const pdfCacheInfo = await lstat(pdfCache);
    if (!pdfCacheInfo.isDirectory() || pdfCacheInfo.isSymbolicLink()) throw new Error('Invalid PDF cache directory.');
    await initializeAccountSchema(pool, storage.assetsRoot);
    await initializeSharedFileProjection(pool);
  };
  const provisioner = createAccountDatabaseProvisioner({
    admin: control, secret: secrets.secret, connectAdmin: (database) => socketPool(database, config.pgPort),
    controlRole: AUTH_ROLE, protectedDatabases: [config.legacyDatabase], allowTenantSchemaCreate: true, allowTenantTempTables: true,
    initializeAccount: initSchema,
  });

  const authOptions: FreeAuthOptions = {
    pool: control, baseURL: config.baseURL, trustedOrigins: config.trustedOrigins, secret: secrets.secret,
    provisionAccount: provisioner.provision, isAccountReady: safeStorage.isReady,
  };
  await provisioner.initialize();
  await migrateFreeAuth(authOptions, control);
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
    await provisioner.deleteAccount(accountId, async () => {
      const storage = await safeStorage.prepareStorage(accountId);
      for (const directory of [storage.assetsRoot, storage.cacheRoot, storage.booksRoot]) {
        const expected = path.relative(config.state, directory);
        if (expected.startsWith('..') || expected === '' || path.isAbsolute(expected)) throw new Error('Deletion escaped account storage.');
        await rm(directory, { recursive: true, force: true });
      }
    });
  }

  async function upgradeExisting() {
    const accounts = await control.query<{ account_id: string; database_name: string; runtime_role: string; state: string }>(
      "SELECT account_id, database_name, runtime_role, state FROM pdfit_account_databases WHERE state IN ('ready','deleting')",
    );
    for (const { account_id, database_name, runtime_role, state } of accounts.rows) {
      if (state === 'deleting') {
        await completeFreeAuthDeletion(authOptions, account_id);
        await deleteAccount(account_id);
        continue;
      }
      const db = socketPool(database_name, config.pgPort);
      try {
        await initSchema(db, account_id);
        const role = escapeIdentifier(runtime_role);
        await db.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ' + role);
        await db.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ' + role);
      } finally {
        await db.end();
      }
    }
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
        await exec('pg_dump', ['--host', postgresSocket, '--port', String(config.pgPort), '--username', 'postgres',
          '--format=custom', '--file', pending, '--dbname', config.legacyDatabase]);
        const { rename } = await import('node:fs/promises');
        await chmod(pending, 0o600);
        await rename(pending, archivePath);
      }
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(archivePath)) hash.update(chunk);
      await provisioner.provisionLegacy(accountId, {
        archivePath, sha256: hash.digest('hex'),
        connection: { host: postgresSocket, port: config.pgPort, user: 'postgres' },
        beforeActivate: async () => {
          const scope = await safeStorage.prepareStorage(accountId);
          await Promise.all(['bookmarks', 'thumbnails', 'ocr', 'speech-audio'].map(async (name) => {
            const source = config.legacyDirectory + '/' + name;
            try {
              const entry = await lstat(source);
              if (!entry.isDirectory()) return;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
              throw error;
            }
            await cp(source, path.join(scope.assetsRoot, name), {
              recursive: true, filter: async (file) => !(await lstat(file)).isSymbolicLink(),
            });
          }));
          await grantImportedStorage(scope.assetsRoot);
        },
      });
    } : provisioner.provision;
    const owner = await bootstrapFreeAuthAccount(authOptions, { email, password, allowInitialShortPassword: migrate, provisionAccount });
    if (owner.retired) throw new Error('The installation owner account has been retired.');
    if (migrate) {
      const recorded = await control.query('SELECT 1 FROM pdfit_legacy_owner WHERE account_id=$1', [owner.accountId]);
      if (recorded.rowCount !== 1) throw new Error('Existing account was not provisioned from the legacy database.');
    } else {
      await provisioner.grantMount(owner.accountId, { mountId: LOCAL_MOUNT, prefix: '', writable: true });
    }
    return owner;
  }

  async function grantMount(accountId: string, writable: boolean) {
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(accountId) || !await safeStorage.isReady(accountId)) {
      throw new Error('An active PDFit account is required.');
    }
    await provisioner.grantMount(accountId, { mountId: LOCAL_MOUNT, prefix: '', writable });
  }

  return { config, provisioner, upgradeExisting, bootstrapOwner, grantMount, deleteAccount,
    close: async () => { await safeStorage.close(); await control.end(); } };
}

export async function launchMaintenance() {
  const service = await createMaintenance();
  await service.upgradeExisting();
  const app = express();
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
  await rm(service.config.socketPath, { force: true });
  const server = app.listen(service.config.socketPath, () => {
    void chmod(service.config.socketPath, 0o660);
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
    server.close(() => void service.close());
  });
}
