import { lstat, mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { accountDatabasesTable, accountMountsTable, databaseIdentity, validateMountGrant } from './identity.js';
import type { AccountMountGrant } from './identity.js';
import type { AccountDatabaseConnection } from './database.js';

interface AccountScopeRegistryOptions {
  control: Pool;
  connection: AccountDatabaseConnection;
  secret: string;
  accountsRoot: string;
  bookVolumeRoot?: string;
  generatedRoot?: string;
  maxActiveAccounts?: number;
  maxConnectionsPerAccount?: number;
  onPoolError?: (error: Error) => void;
}

export interface AccountScope {
  accountId: string;
  database: string;
  role: string;
  pool: Pool;
  accountRoot: string;
  cacheRoot: string;
  assetsRoot: string;
  booksRoot: string;
}

export interface AccountScopeLease {
  scope: AccountScope;
  release(): void;
}

interface ActiveScope {
  pending: Promise<AccountScope>;
  leases: number;
  lastUsed: number;
}

interface MountRow {
  account_id: string;
  mount_id: string;
  prefix: string;
  writable: boolean;
}

function mountGrant(row: MountRow): AccountMountGrant {
  return { accountId: row.account_id, mountId: row.mount_id, prefix: row.prefix, writable: row.writable };
}

export class AccountScopeUnavailableError extends Error {
  constructor(readonly code: 'NOT_READY' | 'CAPACITY' | 'CLOSED') {
    super('Account scope unavailable: ' + code);
  }
}

async function privateDirectory(root: string, directory: string, mode = 0o700): Promise<string> {
  const target = path.join(root, directory);
  try {
    await mkdir(target, { mode });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const stat = await lstat(target);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(target, await realpath(target))) {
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

  const scopes = new Map<string, ActiveScope>();
  let closed = false;
  let activity = 0;

  async function prepareStorage(accountId: string): Promise<Pick<AccountScope, 'accountRoot' | 'cacheRoot' | 'assetsRoot' | 'booksRoot'>> {
    const { database } = databaseIdentity(accountId, options.secret);
    await mkdir(options.accountsRoot, { recursive: true, mode: 0o700 });
    const root = await realpath(options.accountsRoot);
    const accountRoot = await privateDirectory(root, database);
    if (options.bookVolumeRoot) {
      const volume = path.resolve(options.bookVolumeRoot);
      if (path.relative(volume, await realpath(volume))) throw new Error('The configured book root redirects to another path');
      const storage = options.generatedRoot
        ? await privateDirectory(path.dirname(options.generatedRoot), path.basename(options.generatedRoot), 0o2770)
        : await privateDirectory(volume, '.pdfit-data', 0o2770);
      const accountStorage = await privateDirectory(storage, database, 0o2770);
      const [cacheRoot, assetsRoot, booksRoot] = await Promise.all([
        privateDirectory(accountStorage, 'cache', 0o2770),
        privateDirectory(accountStorage, 'assets', 0o2770),
        privateDirectory(volume, database, 0o2770),
      ]);
      return { accountRoot, cacheRoot, assetsRoot, booksRoot };
    }
    const [cacheRoot, assetsRoot, booksRoot] = await Promise.all([
      privateDirectory(accountRoot, 'cache'),
      privateDirectory(accountRoot, 'assets'),
      privateDirectory(accountRoot, 'books'),
    ]);
    return { accountRoot, cacheRoot, assetsRoot, booksRoot };
  }

  async function createScope(accountId: string, identity: ReturnType<typeof databaseIdentity>): Promise<AccountScope> {
    const storage = await prepareStorage(accountId);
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
      return { accountId, database: identity.database, role: identity.role, pool, ...storage };
    } catch (error) {
      await pool.end();
      throw error;
    }
  }

  async function isReady(accountId: string): Promise<boolean> {
    if (closed) return false;
    const identity = databaseIdentity(accountId, options.secret);
    const result = await options.control.query(
      'SELECT 1 FROM ' + accountDatabasesTable + " WHERE account_id = $1 AND database_name = $2 AND runtime_role = $3 AND state = 'ready'",
      [accountId, identity.database, identity.role],
    );
    return !closed && result.rowCount === 1;
  }

  async function listReady(): Promise<string[]> {
    const result = await options.control.query<{ account_id: string }>(
      'SELECT account_id FROM ' + accountDatabasesTable + " WHERE state = 'ready' ORDER BY account_id",
    );
    return result.rows.map(({ account_id }) => account_id);
  }

  async function listAccountsForMount(mountId = 'local-books'): Promise<AccountMountGrant[]> {
    validateMountGrant(mountId);
    const result = await options.control.query<MountRow>(
      `SELECT m.account_id, m.mount_id, m.prefix, m.writable FROM ${accountMountsTable} m
       JOIN ${accountDatabasesTable} d USING (account_id)
       WHERE m.mount_id = $1 AND d.state = 'ready' ORDER BY m.account_id`, [mountId],
    );
    return result.rows.map(mountGrant);
  }

  async function getMount(accountId: string, mountId = 'local-books'): Promise<AccountMountGrant | null> {
    validateMountGrant(mountId);
    const result = await options.control.query<MountRow>(
      `SELECT m.account_id, m.mount_id, m.prefix, m.writable FROM ${accountMountsTable} m
       JOIN ${accountDatabasesTable} d USING (account_id)
       WHERE m.mount_id = $1 AND m.account_id = $2 AND d.state = 'ready'`, [mountId, accountId],
    );
    return result.rows[0] ? mountGrant(result.rows[0]) : null;
  }

  async function retire(accountId: string) {
    const slot = scopes.get(accountId);
    if (!slot) return;
    scopes.delete(accountId);
    const scope = await slot.pending.catch(() => null);
    if (scope) await scope.pool.end();
  }

  function reserve(accountId: string): ActiveScope {
    const cached = scopes.get(accountId);
    if (cached) {
      cached.leases += 1;
      return cached;
    }

    let retire: ActiveScope | undefined;
    if (scopes.size >= maxAccounts) {
      const candidate = [...scopes.entries()].filter(([, slot]) => slot.leases === 0)
        .sort(([, left], [, right]) => left.lastUsed - right.lastUsed)[0];
      if (!candidate) throw new AccountScopeUnavailableError('CAPACITY');
      scopes.delete(candidate[0]);
      retire = candidate[1];
    }

    const capacity = retire ? retire.pending.then((scope) => scope.pool.end()) : Promise.resolve();
    const pending = capacity.then(() => createScope(accountId, databaseIdentity(accountId, options.secret)));
    const active = { pending, leases: 1, lastUsed: ++activity };
    scopes.set(accountId, active);
    pending.catch(() => {
      if (scopes.get(accountId) === active) scopes.delete(accountId);
    });
    return active;
  }

  async function acquire(accountId: string): Promise<AccountScopeLease> {
    const ready = await isReady(accountId);
    if (closed) throw new AccountScopeUnavailableError('CLOSED');
    if (!ready) throw new AccountScopeUnavailableError('NOT_READY');

    const active = reserve(accountId);
    const scope = await active.pending;
    let held = true;
    return {
      scope,
      release() {
        if (!held) return;
        held = false;
        active.leases -= 1;
        active.lastUsed = ++activity;
      },
    };
  }

  async function get(accountId: string): Promise<AccountScope> {
    const lease = await acquire(accountId);
    lease.release();
    return lease.scope;
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    await Promise.allSettled([...scopes.values()].map(async ({ pending }) => (await pending).pool.end()));
    scopes.clear();
  }

  return { acquire, close, retire, get, getMount, isReady, listAccountsForMount, listReady, prepareStorage };
}
