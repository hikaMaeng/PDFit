import { lstat, mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { accountDatabasesTable, databaseIdentity } from './identity.js';
import type { AccountDatabaseConnection } from './database.js';

interface AccountScopeRegistryOptions {
  control: Pool;
  connection: AccountDatabaseConnection;
  secret: string;
  cacheRoot: string;
  assetsRoot: string;
  maxActiveAccounts?: number;
  maxConnectionsPerAccount?: number;
  onPoolError?: (error: Error) => void;
}

export interface AccountScope {
  accountId: string;
  database: string;
  role: string;
  pool: Pool;
  cacheRoot: string;
  assetsRoot: string;
}

export class AccountScopeUnavailableError extends Error {
  constructor(readonly code: 'NOT_READY' | 'CAPACITY' | 'CLOSED') {
    super('Account scope unavailable: ' + code);
  }
}

async function privateDirectory(root: string, directory: string, kind: 'cache' | 'assets'): Promise<string> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const base = await realpath(root);
  const target = path.join(base, directory + '_' + kind);
  try {
    await mkdir(target, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const stat = await lstat(target);
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(target) !== target) {
    throw new Error('Account storage directory is not a private directory');
  }
  return target;
}

export function createAccountScopeRegistry(options: AccountScopeRegistryOptions) {
  const maxAccounts = options.maxActiveAccounts ?? 8;
  const maxConnections = options.maxConnectionsPerAccount ?? 2;
  if (!Number.isSafeInteger(maxAccounts) || maxAccounts < 1
    || !Number.isSafeInteger(maxConnections) || maxConnections < 1) {
    throw new Error('Account pool limits must be positive integers');
  }

  const scopes = new Map<string, Promise<AccountScope>>();
  let closed = false;

  async function createScope(accountId: string, identity: ReturnType<typeof databaseIdentity>): Promise<AccountScope> {
    const [cacheRoot, assetsRoot] = await Promise.all([
      privateDirectory(options.cacheRoot, identity.database, 'cache'),
      privateDirectory(options.assetsRoot, identity.database, 'assets'),
    ]);
    const pool = new Pool({
      ...options.connection,
      user: identity.role,
      database: identity.database,
      password: identity.password,
      max: maxConnections,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 5_000,
    });
    pool.on('error', (error: Error) => options.onPoolError?.(error));
    try {
      const result = await pool.query<{ database: string; role: string }>(
        'SELECT current_database() AS database, current_user AS role',
      );
      if (result.rows[0].database !== identity.database || result.rows[0].role !== identity.role) {
        throw new Error('Account database pool does not match its registration');
      }
      return { accountId, database: identity.database, role: identity.role, pool, cacheRoot, assetsRoot };
    } catch (error) {
      await pool.end();
      throw error;
    }
  }

  async function get(accountId: string): Promise<AccountScope> {
    if (closed) throw new AccountScopeUnavailableError('CLOSED');
    const identity = databaseIdentity(accountId, options.secret);
    const result = await options.control.query(
      'SELECT 1 FROM ' + accountDatabasesTable + " WHERE account_id = $1 AND database_name = $2 AND runtime_role = $3 AND state = 'ready'",
      [accountId, identity.database, identity.role],
    );
    if (closed) throw new AccountScopeUnavailableError('CLOSED');
    if (result.rowCount !== 1) throw new AccountScopeUnavailableError('NOT_READY');

    const cached = scopes.get(accountId);
    if (cached) return cached;
    if (scopes.size >= maxAccounts) throw new AccountScopeUnavailableError('CAPACITY');
    const scope = createScope(accountId, identity).catch((error: unknown) => {
      scopes.delete(accountId);
      throw error;
    });
    scopes.set(accountId, scope);
    return scope;
  }

  async function close(): Promise<void> {
    closed = true;
    await Promise.allSettled([...scopes.values()].map(async (pending) => (await pending).pool.end()));
    scopes.clear();
  }

  return { get, close };
}
