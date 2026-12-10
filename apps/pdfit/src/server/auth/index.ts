import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { fromNodeHeaders } from 'better-auth/node';
import { Router, json, type Express, type Request, type RequestHandler, type Response } from 'express';
import type { Pool } from 'pg';
import {
  BUDGET_TABLE, CREDENTIAL_TABLE, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, SESSION_TABLE, USER_TABLE,
  VERIFICATION_TABLE, betterAuthConfig, hmac, identityOrigin, type FreeAuthOptions,
} from './config.js';

export type { FreeAuthOptions } from './config.js';

export interface FreeAuthSession {
  accountId: string;
  sessionId: string;
  email: string;
}

export async function migrateFreeAuth(options: FreeAuthOptions, migratePool: Pool): Promise<void> {
  const migration = await getMigrations(betterAuthConfig(options, migratePool));
  await migration.runMigrations();
  await migratePool.query(`
    CREATE TABLE IF NOT EXISTS ${BUDGET_TABLE} (
      key text PRIMARY KEY,
      hits integer NOT NULL,
      expires_at timestamptz NOT NULL
    )
  `);
  await migratePool.query(`CREATE INDEX IF NOT EXISTS ${BUDGET_TABLE}_expires ON ${BUDGET_TABLE} (expires_at)`);
}

function readEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function readPassword(value: unknown): string | null {
  return typeof value === 'string' && value.length >= MIN_PASSWORD_LENGTH &&
    value.length <= MAX_PASSWORD_LENGTH ? value : null;
}

function readCode(value: unknown): string | null {
  return typeof value === 'string' && /^\d{6}$/.test(value) ? value : null;
}

function writeCookies(response: Response, headers: Headers): void {
  for (const cookie of headers.getSetCookie()) response.append('Set-Cookie', cookie);
}

function requestCookies(headers: Headers): Headers {
  const cookies = headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0]);
  if (cookies.length === 0) throw new Error('Better Auth did not issue a session cookie.');
  return new Headers({ cookie: cookies.join('; ') });
}

function run(handler: (request: Request, response: Response) => Promise<void>): RequestHandler {
  return (request, response, next) => { void handler(request, response).catch(next); };
}

function isCredentialError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('statusCode' in error)) return false;
  return typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500;
}

class SignupBusy extends Error {}

async function withSignupLock<T>(pool: Pool, callback: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let failed: Error | undefined;
  try {
    await client.query('BEGIN');
    const lock = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtext('pdfit-auth-enroll')) AS acquired",
    );
    if (!lock.rows[0].acquired) throw new SignupBusy();
    const result = await callback();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      failed = rollbackError instanceof Error ? rollbackError : new Error('Signup transaction rollback failed.');
    }
    throw error;
  } finally {
    client.release(failed);
  }
}

export async function createFreeAuth(options: FreeAuthOptions) {
  const origin = identityOrigin(options.baseURL);
  if ((options.pool.options.max ?? 10) < 2) {
    throw new Error('The PDFit auth pool requires at least two connections.');
  }
  for (const table of [USER_TABLE, SESSION_TABLE, CREDENTIAL_TABLE, VERIFICATION_TABLE, BUDGET_TABLE]) {
    await options.pool.query(`SELECT 1 FROM ${table} LIMIT 0`);
  }

  const auth = betterAuth(betterAuthConfig(options));
  const router = Router();

  async function reserve(key: string, max: number, seconds: number): Promise<number | undefined> {
    const { rows } = await options.pool.query<{ hits: number }>(`
      INSERT INTO ${BUDGET_TABLE} (key, hits, expires_at)
      VALUES ($1, 1, clock_timestamp() + make_interval(secs => $3))
      ON CONFLICT (key) DO UPDATE
      SET hits = CASE WHEN ${BUDGET_TABLE}.expires_at <= clock_timestamp() THEN 1 ELSE ${BUDGET_TABLE}.hits + 1 END,
          expires_at = CASE WHEN ${BUDGET_TABLE}.expires_at <= clock_timestamp() THEN EXCLUDED.expires_at
            ELSE ${BUDGET_TABLE}.expires_at END
      WHERE ${BUDGET_TABLE}.expires_at <= clock_timestamp() OR ${BUDGET_TABLE}.hits < $2
      RETURNING hits
    `, [key, max, seconds]);
    return rows[0]?.hits;
  }

  async function clearExpiredBudgets(): Promise<void> {
    await options.pool.query(`
      DELETE FROM ${BUDGET_TABLE} WHERE key IN (
        SELECT key FROM ${BUDGET_TABLE} WHERE expires_at <= clock_timestamp()
        ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED
      )
    `);
  }

  async function limit(request: Request, response: Response, kind: 'mail' | 'enroll' | 'login', email: string): Promise<boolean> {
    const ip = request.socket.remoteAddress ?? 'unknown';
    const limits = kind === 'mail' ? [30, 12, 2] : [120, 36, 10];
    const keys = ['all', hmac(options.secret, 'request-ip', ip), hmac(options.secret, 'request-email', email)];
    for (const [index, key] of keys.entries()) {
      const hits = await reserve(`${kind}:${index}:${key}`, limits[index], 60);
      if (hits === undefined) {
        response.set('Retry-After', '60').status(429).json({ error: 'TRY_LATER' });
        return false;
      }
      if (index === 0 && hits === 1) await clearExpiredBudgets();
    }
    return true;
  }

  async function hasPassword(email: string): Promise<boolean> {
    const { rows } = await options.pool.query<{ present: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM ${USER_TABLE} u JOIN ${CREDENTIAL_TABLE} a ON a."userId" = u.id
        WHERE u.email = $1 AND a."providerId" = 'credential' AND a.password IS NOT NULL
      ) AS present
    `, [email]);
    return rows[0].present;
  }

  async function readSession(request: Request, response?: Response): Promise<FreeAuthSession | null> {
    if (request.get('host') !== origin.host) return null;
    const result = await auth.api.getSession({ headers: fromNodeHeaders(request.headers), returnHeaders: true });
    if (!result.response?.user.emailVerified || !await options.isAccountReady(result.response.user.id)) return null;
    if (response) writeCookies(response, result.headers);
    return {
      accountId: result.response.user.id,
      sessionId: result.response.session.id,
      email: result.response.user.email,
    };
  }

  async function persistentLogin(request: Request, response: Response, email: string, password: string): Promise<void> {
    const result = await auth.api.signInEmail({
      body: { email, password, rememberMe: true },
      headers: fromNodeHeaders(request.headers),
      returnHeaders: true,
    });
    let ready = false;
    try {
      if (!await options.isAccountReady(result.response.user.id)) {
        await options.provisionAccount(result.response.user.id);
      }
      ready = await options.isAccountReady(result.response.user.id);
    } finally {
      if (!ready) await auth.api.signOut({ headers: requestCookies(result.headers) });
    }
    if (!ready) throw new Error('PDFit account database is not ready.');
    writeCookies(response, result.headers);
    response.json({ accountId: result.response.user.id, email: result.response.user.email });
  }

  router.use((request, response, next) => {
    response.set('Cache-Control', 'no-store');
    if (request.get('host') !== origin.host ||
        (request.method !== 'GET' && request.method !== 'HEAD' && request.get('origin') !== origin.origin)) {
      response.status(403).json({ error: 'ORIGIN_REQUIRED' });
      return;
    }
    next();
  });
  router.use(json({ limit: '8kb' }));

  router.post('/enroll/start', run(async (request, response) => {
    const email = readEmail(request.body?.email);
    if (!email) {
      response.status(400).json({ error: 'INVALID_EMAIL' });
      return;
    }
    if (!options.sendSignupCode) {
      response.status(503).json({ error: 'SIGNUP_MAIL_UNAVAILABLE' });
      return;
    }
    if (!await limit(request, response, 'mail', email)) return;

    response.status(202).json({ accepted: true });
    void (async () => {
      if (!await hasPassword(email)) {
        await auth.api.sendVerificationOTP({ body: { email, type: 'sign-in' } });
      }
    })().catch(() => console.error('[pdfit] could not dispatch an enrollment code'));
  }));

  router.post('/enroll/finish', run(async (request, response) => {
    const email = readEmail(request.body?.email);
    const password = readPassword(request.body?.password);
    const code = readCode(request.body?.code);
    if (!email || !password || !code) {
      response.status(400).json({ error: 'INVALID_SIGNUP' });
      return;
    }
    if (!options.sendSignupCode) {
      response.status(503).json({ error: 'SIGNUP_MAIL_UNAVAILABLE' });
      return;
    }
    if (!await limit(request, response, 'enroll', email)) return;

    try {
      const created = await withSignupLock(options.pool, async () => {
        if (await hasPassword(email)) return false;
        const proof = await auth.api.signInEmailOTP({ body: { email, otp: code }, returnHeaders: true });
        const headers = requestCookies(proof.headers);
        try {
          await auth.api.setPassword({ headers, body: { newPassword: password } });
        } finally {
          await auth.api.signOut({ headers });
        }
        return true;
      });
      if (!created) {
        response.status(400).json({ error: 'INVALID_SIGNUP' });
        return;
      }
    } catch (error) {
      if (error instanceof SignupBusy) {
        response.set('Retry-After', '1').status(429).json({ error: 'TRY_LATER' });
        return;
      }
      if (!isCredentialError(error)) throw error;
      response.status(400).json({ error: 'INVALID_SIGNUP' });
      return;
    }
    await persistentLogin(request, response, email, password);
  }));

  router.post('/sign-in/email', run(async (request, response) => {
    const email = readEmail(request.body?.email);
    const password = readPassword(request.body?.password);
    if (!email || !password) {
      response.status(401).json({ error: 'INVALID_CREDENTIALS' });
      return;
    }
    if (!await limit(request, response, 'login', email)) return;

    try {
      await persistentLogin(request, response, email, password);
    } catch (error) {
      if (!isCredentialError(error)) throw error;
      response.status(401).json({ error: 'INVALID_CREDENTIALS' });
    }
  }));

  router.get('/get-session', run(async (request, response) => {
    const session = await readSession(request, response);
    if (!session) {
      response.status(401).json({ error: 'UNAUTHENTICATED' });
      return;
    }
    response.json({ accountId: session.accountId, email: session.email });
  }));

  router.post('/sign-out', run(async (request, response) => {
    const result = await auth.api.signOut({ headers: fromNodeHeaders(request.headers), returnHeaders: true });
    writeCookies(response, result.headers);
    response.status(204).end();
  }));

  router.use((_request, response) => { response.status(404).json({ error: 'NOT_FOUND' }); });
  router.use(((error, _request, response, _next) => {
    const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
    if (status === 400 || status === 413) {
      response.status(status).json({ error: 'INVALID_REQUEST' });
      return;
    }
    response.status(503).json({ error: 'AUTH_UNAVAILABLE' });
  }) satisfies import('express').ErrorRequestHandler);

  return {
    mount(app: Express): void { app.use('/api/auth', router); },
    readSession,
  };
}
