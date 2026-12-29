import { escapeIdentifier, escapeLiteral } from 'pg';
import type { Pool, PoolClient, PoolConfig } from 'pg';
import { accountDatabasesTable, accountMountsTable, databaseIdentity, validateMountGrant } from './identity.js';
import { restoreLegacyArchive } from './legacy.js';
import type { AccountMountGrant } from './identity.js';
import type { LegacyRestoreOptions } from './legacy.js';

export type AccountDatabaseConnection = Pick<PoolConfig, 'host' | 'port' | 'ssl'>;

const legacyOwnerTable = 'public.pdfit_legacy_owner';

interface AccountDatabaseProvisionerOptions {
  admin: Pool;
  secret: string;
  connectAdmin: (database: string) => Pool;
  controlRole?: string;
  protectedDatabases?: readonly string[];
  initializeAccount?: (pool: Pool, accountId: string) => Promise<void>;
  allowTenantSchemaCreate?: boolean;
  allowTenantTempTables?: boolean;
  grantLegacyBookRoot?: boolean;
  beforeIdentityRemoval?: (context: { accountId: string; control: PoolClient }) => Promise<void>;
  beforeDatabaseRemoval?: (context: { accountId: string; tenant: PoolClient }) => Promise<void>;
}

interface DatabaseRegistration {
  database_name: string;
  runtime_role: string;
  state: 'preparing' | 'ready' | 'deleting' | 'deleted';
}

interface RoleState {
  oid: number;
  rolcanlogin: boolean;
  privileged: boolean;
}

async function roleState(client: PoolClient, role: string): Promise<RoleState | undefined> {
  const result = await client.query<RoleState>(
    `SELECT r.oid, r.rolcanlogin,
       r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
       OR EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid OR m.roleid = r.oid) AS privileged
     FROM pg_roles r WHERE r.rolname = $1`, [role],
  );
  return result.rows[0];
}

async function withClient<T>(pool: Pool, action: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    return await action(client);
  } finally {
    client.release();
  }
}

async function lockAccount(client: PoolClient, database: string): Promise<void> {
  await client.query("SELECT pg_advisory_lock(hashtext('pdfit account database'), hashtext($1))", [database]);
}

async function unlockAccount(client: PoolClient, database: string): Promise<void> {
  await client.query("SELECT pg_advisory_unlock(hashtext('pdfit account database'), hashtext($1))", [database]);
}

export function createAccountDatabaseProvisioner(options: AccountDatabaseProvisionerOptions) {
  const {
    admin, secret, connectAdmin, controlRole, protectedDatabases = [], initializeAccount,
    allowTenantSchemaCreate = false, allowTenantTempTables = false, grantLegacyBookRoot = true,
  } = options;

  async function initialize(): Promise<void> {
    await withClient(admin, async (client) => {
      await client.query(`CREATE TABLE IF NOT EXISTS ${accountDatabasesTable} (
        account_id TEXT PRIMARY KEY,
        database_name NAME NOT NULL UNIQUE,
        runtime_role NAME NOT NULL UNIQUE,
        state TEXT NOT NULL CHECK (state IN ('preparing', 'ready', 'deleting', 'deleted'))
      )`);

      await client.query(`DO $migration$
        BEGIN
          IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = '${accountDatabasesTable}'::regclass
            AND conname = 'pdfit_account_databases_state_check' AND pg_get_constraintdef(oid) LIKE '%deleted%') THEN
            ALTER TABLE ${accountDatabasesTable} DROP CONSTRAINT IF EXISTS pdfit_account_databases_state_check;
            ALTER TABLE ${accountDatabasesTable} ADD CONSTRAINT pdfit_account_databases_state_check
              CHECK (state IN ('preparing', 'ready', 'deleting', 'deleted'));
          END IF;
        END $migration$`);
      await client.query(`CREATE TABLE IF NOT EXISTS ${accountMountsTable} (
        account_id TEXT NOT NULL REFERENCES ${accountDatabasesTable}(account_id) ON DELETE CASCADE,
        mount_id TEXT NOT NULL,
        prefix TEXT NOT NULL CHECK (prefix = ''),
        writable BOOLEAN NOT NULL,
        PRIMARY KEY (account_id, mount_id)
      )`);
      await client.query(`CREATE TABLE IF NOT EXISTS ${legacyOwnerTable} (
        id BOOLEAN PRIMARY KEY CHECK (id),
        account_id TEXT NOT NULL,
        sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$')
      )`);

      const current = await client.query<{ database: string }>('SELECT current_database() AS database');
      const controlDatabase = current.rows[0].database;
      if (controlRole) {
        const escaped = escapeIdentifier(controlRole);
        await client.query('GRANT CONNECT ON DATABASE ' + escapeIdentifier(controlDatabase) + ' TO ' + escaped);
        await client.query('GRANT USAGE ON SCHEMA public TO ' + escaped);
        await client.query('GRANT SELECT ON ' + accountDatabasesTable + ', ' + accountMountsTable + ' TO ' + escaped);
      }
      for (const database of new Set([controlDatabase, 'postgres', 'template1', ...protectedDatabases])) {
        await client.query('REVOKE CONNECT, TEMPORARY ON DATABASE ' + escapeIdentifier(database) + ' FROM PUBLIC');
      }
    });
  }

  async function grantMount(accountId: string, grant: Omit<AccountMountGrant, 'accountId'>): Promise<void> {
    const { database } = databaseIdentity(accountId, secret);
    validateMountGrant(grant.mountId, grant.prefix);
    await withClient(admin, async (client) => {
      await lockAccount(client, database);
      try {
        const result = await client.query(
          `INSERT INTO ${accountMountsTable} (account_id, mount_id, prefix, writable)
           SELECT account_id, $2, $3, $4 FROM ${accountDatabasesTable} WHERE account_id = $1 AND state = 'ready'
           ON CONFLICT (account_id, mount_id) DO UPDATE SET prefix = excluded.prefix, writable = excluded.writable`,
          [accountId, grant.mountId, grant.prefix, grant.writable],
        );
        if (result.rowCount !== 1) throw new Error('Mount grant requires a ready account');
      } finally {
        await unlockAccount(client, database);
      }
    });
  }

  async function provisionLegacy(accountId: string, options: LegacyRestoreOptions): Promise<void> {
    if (!/^[0-9a-f]{64}$/.test(options.sha256)) throw new Error('Legacy fingerprint must be a SHA-256 hex digest');
    await provisionDatabase(accountId, options);
  }

  async function provision(accountId: string): Promise<void> {
    await provisionDatabase(accountId);
  }

  async function provisionDatabase(accountId: string, legacy?: LegacyRestoreOptions): Promise<void> {
    const identity = databaseIdentity(accountId, secret);
    const database = escapeIdentifier(identity.database);
    const owner = escapeIdentifier(identity.owner);
    const runtime = escapeIdentifier(identity.role);

    await withClient(admin, async (client) => {
      await lockAccount(client, identity.database);
      try {
        const registered = await client.query<DatabaseRegistration>(
          'SELECT database_name, runtime_role, state FROM ' + accountDatabasesTable + ' WHERE account_id = $1',
          [accountId],
        );
        const registration = registered.rows[0];
        if (registration?.state === 'deleting' || registration?.state === 'deleted') {
          throw new Error('Account database has been retired');
        }
        const ownerRole = await roleState(client, identity.owner);
        const runtimeRole = await roleState(client, identity.role);
        const installed = await client.query<{ datdba: number }>(
          'SELECT datdba FROM pg_database WHERE datname = $1', [identity.database],
        );
        const installedDatabase = installed.rows[0];

        if (registration && (registration.database_name !== identity.database || registration.runtime_role !== identity.role)) {
          throw new Error('Account database registration does not match its identity');
        }
        if (!registration && (ownerRole || runtimeRole || installedDatabase)) {
          throw new Error('Account database identity is already in use');
        }
        if (ownerRole && (ownerRole.rolcanlogin || ownerRole.privileged)
          || runtimeRole && (!runtimeRole.rolcanlogin || runtimeRole.privileged)
          || installedDatabase && installedDatabase.datdba !== ownerRole?.oid) {
          throw new Error('Account database roles or owner are invalid');
        }

        const claimed = await client.query<{ account_id: string; sha256: string }>(
          'SELECT account_id, sha256 FROM ' + legacyOwnerTable + ' WHERE id',
        );
        const legacyOwner = claimed.rows[0];
        if (legacy && (!legacyOwner && registration || legacyOwner && (legacyOwner.account_id !== accountId
          || legacyOwner.sha256 !== legacy.sha256))) {
          throw new Error('Legacy snapshot is reserved for another account or snapshot');
        }
        if (!legacy && registration?.state === 'preparing' && legacyOwner?.account_id === accountId) {
          throw new Error('Account preparation must resume with its original legacy snapshot');
        }

        if (registration?.state === 'ready') {
          if (!ownerRole || !runtimeRole || !installedDatabase) throw new Error('Ready account database is incomplete');
          await verifyDatabaseBoundary(client, identity.role, identity.database);
          return;
        }

        if (!registration) {
          await client.query('BEGIN');
          try {
            await client.query(
              'INSERT INTO ' + accountDatabasesTable + " (account_id, database_name, runtime_role, state) VALUES ($1, $2, $3, 'preparing')",
              [accountId, identity.database, identity.role],
            );
            if (legacy) {
              await client.query('INSERT INTO ' + legacyOwnerTable + ' VALUES (true, $1, $2)', [accountId, legacy.sha256]);
            }
            await client.query('COMMIT');
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          }
        }
        if (!ownerRole) await client.query('CREATE ROLE ' + owner + ' NOLOGIN');
        if (!runtimeRole) {
          await client.query('CREATE ROLE ' + runtime + ' LOGIN PASSWORD ' + escapeLiteral(identity.password));
        }

        if (!installedDatabase) {
          await client.query('CREATE DATABASE ' + database + ' OWNER ' + owner + ' TEMPLATE template0 ALLOW_CONNECTIONS false');
        }
        await client.query('REVOKE ALL ON DATABASE ' + database + ' FROM PUBLIC');
        await client.query('ALTER DATABASE ' + database + ' ALLOW_CONNECTIONS true');

        const tenant = connectAdmin(identity.database);
        try {
          const connected = await tenant.query<{ database: string }>('SELECT current_database() AS database');
          if (connected.rows[0].database !== identity.database) throw new Error('Account migration pool points to another database');
          await tenant.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
          if (legacy) {
            await restoreLegacyArchive(tenant, identity.database, legacy);
            await legacy.beforeActivate?.({ database: identity.database, accountId, owner: identity.owner });
          }
          await initializeAccount?.(tenant, accountId);
          await tenant.query((allowTenantSchemaCreate ? 'GRANT USAGE, CREATE' : 'GRANT USAGE') + ' ON SCHEMA public TO ' + runtime);
          await tenant.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ' + runtime);
          await tenant.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ' + runtime);
          await tenant.query('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC');
          // Full-text and vector operations can rely on extension functions in public.
          await tenant.query('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ' + runtime);
        } finally {
          await tenant.end();
        }

        await client.query('BEGIN');
        try {
          const privileges = allowTenantTempTables ? 'CONNECT, TEMPORARY' : 'CONNECT';
          await client.query('GRANT ' + privileges + ' ON DATABASE ' + database + ' TO ' + runtime);
          await verifyDatabaseBoundary(client, identity.role, identity.database);
          if (legacy && grantLegacyBookRoot) {
            await client.query(
              `INSERT INTO ${accountMountsTable} (account_id, mount_id, prefix, writable) VALUES ($1, 'local-books', '', true)`,
              [accountId],
            );
          }
          await client.query('UPDATE ' + accountDatabasesTable + " SET state = 'ready' WHERE account_id = $1", [accountId]);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      } finally {
        await unlockAccount(client, identity.database);
      }
    });
  }

  async function changeDeletionState(
    accountId: string,
    change: (client: PoolClient, identity: ReturnType<typeof databaseIdentity>, state: DatabaseRegistration['state']) => Promise<void>,
  ): Promise<void> {
    const identity = databaseIdentity(accountId, secret);
    await withClient(admin, async (client) => {
      await lockAccount(client, identity.database);
      try {
        const result = await client.query<DatabaseRegistration>(
          `SELECT database_name, runtime_role, state FROM ${accountDatabasesTable} WHERE account_id = $1`, [accountId],
        );
        const existing = result.rows[0];
        if (!existing || existing.database_name !== identity.database || existing.runtime_role !== identity.role) {
          throw new Error('Account deletion requires a verified database registration');
        }
        if (existing.state !== 'deleted') await change(client, identity, existing.state);
      } finally {
        await unlockAccount(client, identity.database);
      }
    });
  }

  async function verifyDeletionTarget(client: PoolClient, identity: ReturnType<typeof databaseIdentity>): Promise<boolean> {
    const result = await client.query<{ datdba: number }>(
      'SELECT datdba FROM pg_database WHERE datname = $1', [identity.database],
    );
    const owner = await roleState(client, identity.owner);
    const runtime = await roleState(client, identity.role);
    const installed = result.rows[0];
    if (installed && installed.datdba !== owner?.oid
      || owner && (owner.rolcanlogin || owner.privileged)
      || runtime?.privileged) {
      throw new Error('Account deletion target privileges or ownership do not match');
    }
    return Boolean(installed);
  }

  async function cleanBeforeIdentityRemoval(client: PoolClient, accountId: string) {
    if (!options.beforeIdentityRemoval) return;
    await client.query('BEGIN');
    try {
      await options.beforeIdentityRemoval({ accountId, control: client });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }

  async function beginDeletion(accountId: string): Promise<void> {
    await changeDeletionState(accountId, async (client, identity, state) => {
      const installed = await verifyDeletionTarget(client, identity);
      if (state === 'deleting') {
        await cleanBeforeIdentityRemoval(client, accountId);
        return;
      }
      if (state !== 'ready' || !installed) {
        throw new Error('Account must be ready before deletion starts');
      }
      const database = escapeIdentifier(identity.database);
      const runtime = escapeIdentifier(identity.role);
      await client.query('BEGIN');
      try {
        await client.query(`UPDATE ${accountDatabasesTable} SET state = 'deleting' WHERE account_id = $1`, [accountId]);
        await client.query(`DELETE FROM ${accountMountsTable} WHERE account_id = $1`, [accountId]);
        await client.query('REVOKE CONNECT ON DATABASE ' + database + ' FROM ' + runtime);
        await client.query('ALTER ROLE ' + runtime + ' NOLOGIN');
        await client.query('ALTER DATABASE ' + database + ' ALLOW_CONNECTIONS false');
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      await cleanBeforeIdentityRemoval(client, accountId);
    });
  }

  async function deleteAccount(accountId: string, beforeComplete?: () => Promise<void>): Promise<void> {
    await changeDeletionState(accountId, async (client, identity, state) => {
      if (state !== 'deleting') throw new Error('Account deletion must be started before data removal');
      if (await verifyDeletionTarget(client, identity)) {
        const database = escapeIdentifier(identity.database);
        if (options.beforeDatabaseRemoval) {
          // Only the maintenance superuser can open a connection at limit 0.
          // Disable new connections again before handing the session to features.
          await client.query('ALTER DATABASE ' + database + ' CONNECTION LIMIT 0 ALLOW_CONNECTIONS true');
          const tenant = connectAdmin(identity.database);
          let session: PoolClient | undefined;
          try {
            try {
              session = await tenant.connect();
            } finally {
              await client.query('ALTER DATABASE ' + database + ' ALLOW_CONNECTIONS false');
            }
            const result = await session.query('SELECT current_database() AS name');
            if (result.rows[0].name !== identity.database) throw new Error('Wrong account cleanup database');
            const stopped = await client.query<{ ok: boolean }>(`SELECT pg_terminate_backend(pid, 5000) AS ok
              FROM pg_stat_activity WHERE datname=$1 AND usename=$2`, [identity.database, identity.role]);
            if (stopped.rows.some(row => !row.ok)) throw new Error('Account connections are still active');
            await session.query('SET search_path = pg_catalog');
            await session.query('SET ROLE ' + escapeIdentifier(identity.role));
            await session.query('SET default_transaction_read_only = on');
            await options.beforeDatabaseRemoval({ accountId, tenant: session });
          } finally {
            session?.release(true);
            await tenant.end();
          }
        }
        await client.query('DROP DATABASE ' + database + ' WITH (FORCE)');
      }
      await beforeComplete?.();
      await client.query('BEGIN');
      try {
        await client.query('DROP ROLE IF EXISTS ' + escapeIdentifier(identity.role));
        await client.query('DROP ROLE IF EXISTS ' + escapeIdentifier(identity.owner));
        await client.query(`UPDATE ${accountDatabasesTable} SET state = 'deleted' WHERE account_id = $1`, [accountId]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    });
  }

  return { initialize, provision, provisionLegacy, grantMount, beginDeletion, deleteAccount };
}

async function verifyDatabaseBoundary(client: PoolClient, role: string, database: string): Promise<void> {
  const result = await client.query<{ allowed: boolean; other_access: boolean }>(
    `SELECT has_database_privilege($1, $2, 'CONNECT') AS allowed,
       EXISTS (SELECT FROM pg_database d WHERE d.datallowconn AND d.datname <> $2
         AND has_database_privilege($1, d.oid, 'CONNECT')) AS other_access`,
    [role, database],
  );
  const boundary = result.rows[0];
  if (!boundary.allowed || boundary.other_access) {
    throw new Error('Account runtime role has an invalid database access boundary');
  }
}
