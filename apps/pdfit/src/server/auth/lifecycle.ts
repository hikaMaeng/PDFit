import { betterAuth } from 'better-auth';
import type { Pool, PoolClient } from 'pg';
import {
  BOOTSTRAP_TABLE, CREDENTIAL_TABLE, MIN_PASSWORD_LENGTH, USER_TABLE, betterAuthConfig,
  readEmail, readPassword, type FreeAuthOptions,
} from './config.js';

export class AccountCreationBusy extends Error {}

export async function withAccountCreationLock<T>(pool: Pool, callback: (client: PoolClient) => Promise<T>): Promise<T> {
  if ((pool.options.max ?? 10) < 2) throw new Error('The PDFit auth pool requires at least two connections.');
  const client = await pool.connect();
  let acquired = false;
  let failed: Error | undefined;
  try {
    const lock = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext('pdfit-auth-enroll')) AS acquired",
    );
    acquired = lock.rows[0].acquired;
    if (!acquired) throw new AccountCreationBusy();
    return await callback(client);
  } finally {
    try {
      if (acquired) await client.query("SELECT pg_advisory_unlock(hashtext('pdfit-auth-enroll'))");
    } catch (error) {
      failed = error instanceof Error ? error : new Error('Account creation lock cleanup failed.');
      throw failed;
    } finally {
      client.release(failed);
    }
  }
}

interface FreeBootstrapAccount {
  email: string;
  password?: string;
  allowInitialShortPassword?: boolean;
  provisionAccount?: (accountId: string) => Promise<void>;
}

interface BootstrapIdentity {
  id: string;
  email: string;
  role: string | null;
  verified: boolean;
  hasPassword: boolean;
}

const bootstrapIdentityQuery = `
  SELECT u.id, u.email, u.role, u."emailVerified" AS verified, EXISTS (
    SELECT 1 FROM ${CREDENTIAL_TABLE} c
    WHERE c."userId" = u.id AND c."providerId" = 'credential' AND c.password IS NOT NULL
  ) AS "hasPassword" FROM ${USER_TABLE} u
`;

export async function bootstrapFreeAuthAccount(options: FreeAuthOptions, input: FreeBootstrapAccount) {
  const email = readEmail(input.email);
  if (!email) throw new Error('A valid installation owner email is required.');

  const result = await withAccountCreationLock(options.pool, async (client) => {
    const { rows: [marker] } = await client.query<{ account_id: string | null; pending_email: string | null }>(
      `SELECT account_id, pending_email FROM ${BOOTSTRAP_TABLE} WHERE singleton`,
    );
    if (marker?.account_id) {
      const { rows: [user] } = await client.query<BootstrapIdentity>(
        bootstrapIdentityQuery + ' WHERE u.id = $1',
        [marker.account_id],
      );
      if (!user) return { accountId: marker.account_id, created: false, retired: true };
      if (!user.verified || !user.hasPassword || user.email !== email) {
        throw new Error('The configured email does not identify the existing installation owner.');
      }
      return { accountId: user.id, created: false, retired: false };
    }
    if (marker?.pending_email && marker.pending_email !== email) {
      throw new Error('The installation owner setup is already reserved for another email.');
    }

    const { rows: [existing] } = await client.query<BootstrapIdentity>(bootstrapIdentityQuery + ' WHERE u.email = $1', [email]);
    if (existing && (!marker || existing.role !== 'admin' || !existing.verified || !existing.hasPassword)) {
      throw new Error('The bootstrap address is already used by another account.');
    }

    let accountId = existing?.id;
    if (!accountId) {
      const password = readPassword(input.password, input.allowInitialShortPassword ? 1 : MIN_PASSWORD_LENGTH);
      if (!password) throw new Error('The first installation owner setup requires a valid password.');
      if (!marker) {
        const users = await client.query(`SELECT 1 FROM ${USER_TABLE} LIMIT 1`);
        if (users.rowCount) throw new Error('Installation owner bootstrap is limited to first account creation.');
        await client.query(`INSERT INTO ${BOOTSTRAP_TABLE} (singleton, pending_email) VALUES (true, $1)`, [email]);
      }
      const auth = betterAuth(betterAuthConfig(options));
      const created = await auth.api.createUser({
        body: { email, password, name: 'PDFit', role: 'admin', data: { emailVerified: true } },
      });
      accountId = created.user.id;
    }

    await client.query(
      `UPDATE ${BOOTSTRAP_TABLE} SET account_id = $1, pending_email = NULL WHERE singleton AND pending_email = $2`,
      [accountId, email],
    );
    return { accountId, created: !existing, retired: false };
  });

  if (!result.retired && !await options.isAccountReady(result.accountId)) {
    await (input.provisionAccount ?? options.provisionAccount)(result.accountId);
    if (!await options.isAccountReady(result.accountId)) throw new Error('Installation owner database is not ready.');
  }
  return result;
}

export async function completeFreeAuthDeletion(options: FreeAuthOptions, accountId: string): Promise<void> {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(accountId)) {
    throw new Error('Invalid account ID for identity removal.');
  }
  if (await options.isAccountReady(accountId)) throw new Error('Cut off account access before removing its identity.');
  const { internalAdapter } = await betterAuth(betterAuthConfig(options)).$context;
  await internalAdapter.deleteUser(accountId);
  await internalAdapter.deleteUserSessions(accountId);
}
