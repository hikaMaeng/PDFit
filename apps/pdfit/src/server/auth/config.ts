import { createHmac } from 'node:crypto';
import type { BetterAuthOptions } from 'better-auth';
import { admin } from 'better-auth/plugins/admin';
import type { Pool } from 'pg';

export const USER_TABLE = 'pdfit_auth_user';
export const SESSION_TABLE = 'pdfit_auth_session';
export const CREDENTIAL_TABLE = 'pdfit_auth_credential';
export const VERIFICATION_TABLE = 'pdfit_auth_verification';
export const BUDGET_TABLE = 'pdfit_auth_request_budget';
export const BOOTSTRAP_TABLE = 'pdfit_auth_bootstrap';
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

export interface FreeAuthOptions {
  pool: Pool;
  baseURL: string;
  trustedOrigins?: string[];
  secret: string;
  provisionAccount: (accountId: string) => Promise<void>;
  isAccountReady: (accountId: string) => Promise<boolean>;
  importBrowserSettings?: (accountId: string) => boolean;
  isRegistrationOpen?: () => Promise<boolean>;
  beginAccountDeletion?: (accountId: string) => Promise<void>;
  deleteAccount?: (accountId: string) => Promise<void>;
  onSessionsRevoked?: (scope: { accountId: string; onlySessionId?: string }) => void | Promise<void>;
}

export function hmac(secret: string, scope: string, value: string): string {
  return createHmac('sha256', secret).update(scope).update('\0').update(value).digest('hex');
}

export function identityOrigin(value: string): URL {
  const url = new URL(value);
  const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]' || url.hostname === 'localhost';
  if (url.origin !== value || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) {
    throw new Error('PDFit authentication requires an HTTPS origin or a loopback HTTP origin.');
  }
  return url;
}

export function readEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export function readPassword(value: unknown, minimum = MIN_PASSWORD_LENGTH): string | null {
  return typeof value === 'string' && value.length >= minimum && value.length <= MAX_PASSWORD_LENGTH ? value : null;
}

export function betterAuthConfig(options: FreeAuthOptions, pool = options.pool) {
  const origin = identityOrigin(options.baseURL);
  if (Buffer.byteLength(options.secret) < 32) {
    throw new Error('PDFit authentication requires a persistent signing secret of at least 32 bytes.');
  }

  return {
    appName: 'PDFit Free',
    database: pool,
    baseURL: origin.origin,
    secret: options.secret,
    trustedOrigins: [origin.origin],
    telemetry: { enabled: false },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
    },
    user: {
      modelName: USER_TABLE,
      deleteUser: {
        enabled: Boolean(options.beginAccountDeletion && options.deleteAccount),
        async beforeDelete(user) {
          await options.beginAccountDeletion?.(user.id);
          await options.onSessionsRevoked?.({ accountId: user.id });
        },
        async afterDelete(user) { await options.deleteAccount?.(user.id); },
      },
    },
    account: { modelName: CREDENTIAL_TABLE },
    verification: { modelName: VERIFICATION_TABLE },
    session: {
      modelName: SESSION_TABLE,
      expiresIn: 365 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
      cookieCache: { enabled: false },
    },
    advanced: {
      ipAddress: { ipAddressHeaders: [] },
      database: { generateId: 'uuid' },
      useSecureCookies: origin.protocol === 'https:',
      cookiePrefix: 'pdfit',
    },
    plugins: [admin()],
  } satisfies BetterAuthOptions;
}
