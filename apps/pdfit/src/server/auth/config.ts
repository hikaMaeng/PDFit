import { createHmac } from 'node:crypto';
import type { BetterAuthOptions } from 'better-auth';
import { emailOTP } from 'better-auth/plugins/email-otp';
import type { Pool } from 'pg';

export const USER_TABLE = 'pdfit_auth_user';
export const SESSION_TABLE = 'pdfit_auth_session';
export const CREDENTIAL_TABLE = 'pdfit_auth_credential';
export const VERIFICATION_TABLE = 'pdfit_auth_verification';
export const BUDGET_TABLE = 'pdfit_auth_request_budget';
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

export interface FreeAuthOptions {
  pool: Pool;
  baseURL: string;
  secret: string;
  provisionAccount: (accountId: string) => Promise<void>;
  isAccountReady: (accountId: string) => Promise<boolean>;
  sendSignupCode?: (email: string, code: string) => Promise<void>;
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
      disableSignUp: true,
      requireEmailVerification: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
    },
    user: { modelName: USER_TABLE },
    account: { modelName: CREDENTIAL_TABLE },
    verification: { modelName: VERIFICATION_TABLE },
    session: {
      modelName: SESSION_TABLE,
      expiresIn: 365 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
      cookieCache: { enabled: false },
    },
    advanced: {
      database: { generateId: 'uuid' },
      useSecureCookies: origin.protocol === 'https:',
      cookiePrefix: 'pdfit',
    },
    plugins: [
      emailOTP({
        expiresIn: 300,
        allowedAttempts: 5,
        storeOTP: { hash: (code) => Promise.resolve(hmac(options.secret, 'signup-code', code)) },
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== 'sign-in' || !options.sendSignupCode) {
            throw new Error('PDFit signup code delivery is unavailable.');
          }
          await options.sendSignupCode(email, otp);
        },
      }),
    ],
  } satisfies BetterAuthOptions;
}
