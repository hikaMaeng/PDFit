import { escapeIdentifier, escapeLiteral } from 'pg';
import type { Pool, PoolClient, PoolConfig } from 'pg';
import { accountDatabasesTable, databaseIdentity } from './identity.js';

export type AccountDatabaseConnection = Pick<PoolConfig, 'host' | 'port' | 'ssl'>;

interface AccountDatabaseProvisionerOptions {
  admin: Pool;
  secret: string;
  connectAdmin: (database: string) => Pool;
  controlRole?: string;
  protectedDatabases?: readonly string[];
  initializeAccount?: (pool: Pool) => Promise<void>;
}

interface DatabaseRegistration {
  database_name: string;
  runtime_role: string;
  state: 'preparing' | 'ready';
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
  const { admin, secret, connectAdmin, controlRole, protectedDatabases = [], initializeAccount } = options;

  async function initialize(): Promise<void> {
    await withClient(admin, async (client) => {
      await client.query(`CREATE TABLE IF NOT EXISTS ${accountDatabasesTable} (
        account_id TEXT PRIMARY KEY,
        database_name NAME NOT NULL UNIQUE,
        runtime_role NAME NOT NULL UNIQUE,
        state TEXT NOT NULL CHECK (state IN ('preparing', 'ready'))
      )`);

      const current = await client.query<{ database: string }>('SELECT current_database() AS database');
      const controlDatabase = current.rows[0].database;
      if (controlRole) {
        const escaped = escapeIdentifier(controlRole);
        await client.query('GRANT CONNECT ON DATABASE ' + escapeIdentifier(controlDatabase) + ' TO ' + escaped);
        await client.query('GRANT USAGE ON SCHEMA public TO ' + escaped);
        await client.query('GRANT SELECT ON ' + accountDatabasesTable + ' TO ' + escaped);
      }
      for (const database of new Set([controlDatabase, 'postgres', 'template1', ...protectedDatabases])) {
        await client.query('REVOKE CONNECT, TEMPORARY ON DATABASE ' + escapeIdentifier(database) + ' FROM PUBLIC');
      }
    });
  }

  async function provision(accountId: string): Promise<void> {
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

        if (registration?.state === 'ready') {
          if (!ownerRole || !runtimeRole || !installedDatabase) throw new Error('Ready account database is incomplete');
          await verifyDatabaseBoundary(client, identity.role, identity.database);
          return;
        }

        if (!registration) {
          await client.query(
            'INSERT INTO ' + accountDatabasesTable + " (account_id, database_name, runtime_role, state) VALUES ($1, $2, $3, 'preparing')",
            [accountId, identity.database, identity.role],
          );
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
          await initializeAccount?.(tenant);
          await tenant.query('GRANT USAGE ON SCHEMA public TO ' + runtime);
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
          await client.query('GRANT CONNECT ON DATABASE ' + database + ' TO ' + runtime);
          await verifyDatabaseBoundary(client, identity.role, identity.database);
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

  return { initialize, provision };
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
