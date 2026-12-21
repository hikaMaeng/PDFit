import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { fromNodeHeaders } from 'better-auth/node';
import { Router, json, type Express, type Request, type RequestHandler, type Response } from 'express';
import type { Pool } from 'pg';
import {
  BOOTSTRAP_TABLE, BUDGET_TABLE, CREDENTIAL_TABLE, SESSION_TABLE, USER_TABLE, VERIFICATION_TABLE,
  betterAuthConfig, hmac, identityOrigin, readEmail, readPassword, type FreeAuthOptions,
} from './config.js';
import { AccountCreationBusy, withAccountCreationLock } from './lifecycle.js';

export type { FreeAuthOptions } from './config.js';
export { bootstrapFreeAuthAccount, completeFreeAuthDeletion } from './lifecycle.js';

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
  await migratePool.query(`
    CREATE TABLE IF NOT EXISTS ${BOOTSTRAP_TABLE} (
      singleton boolean PRIMARY KEY CHECK (singleton),
      account_id uuid,
      pending_email text,
      CHECK ((account_id IS NULL) <> (pending_email IS NULL))
    )
  `);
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

type AuthProvider = ReturnType<typeof makeProvider>;

function makeProvider(options: FreeAuthOptions, origin: URL) {
  return { origin, auth: betterAuth(betterAuthConfig({ ...options, baseURL: origin.origin })) };
}

export async function createFreeAuth(options: FreeAuthOptions) {
  if ((options.pool.options.max ?? 10) < 2) {
    throw new Error('The PDFit auth pool requires at least two connections.');
  }
  for (const table of [USER_TABLE, SESSION_TABLE, CREDENTIAL_TABLE, VERIFICATION_TABLE, BUDGET_TABLE, BOOTSTRAP_TABLE]) {
    await options.pool.query(`SELECT 1 FROM ${table} LIMIT 0`);
  }

  const candidates = new Map<string, AuthProvider>();
  for (const address of new Set([options.baseURL, ...(options.trustedOrigins ?? [])])) {
    const origin = identityOrigin(address);
    if (candidates.has(origin.host)) throw new Error('PDFit authentication requires one scheme per allowed host.');
    candidates.set(origin.host, makeProvider(options, origin));
  }
  const router = Router();

  function getProvider(request: Request): AuthProvider | undefined {
    return candidates.get(request.get('host') ?? '');
  }

  function provider(request: Request): AuthProvider {
    const match = getProvider(request);
    if (!match) throw new Error('Unknown PDFit authentication host.');
    return match;
  }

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

  async function limit(
    request: Request,
    response: Response,
    kind: 'signup' | 'login' | 'account',
    email: string,
  ): Promise<boolean> {
    const ip = request.socket.remoteAddress ?? 'unknown';
    const limits = kind === 'signup' ? [30, 12, 4] : [120, 36, 10];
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

  async function registrationReserved(email: string): Promise<boolean> {
    const { rows } = await options.pool.query<{ present: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM ${USER_TABLE} WHERE email = $1
        UNION ALL
        SELECT 1 FROM ${BOOTSTRAP_TABLE} WHERE singleton AND pending_email = $1
      ) AS present
    `, [email]);
    return rows[0].present;
  }

  async function readSession(request: Request, response?: Response): Promise<FreeAuthSession | null> {
    const match = getProvider(request);
    if (!match) return null;
    const result = await match.auth.api.getSession({
      headers: fromNodeHeaders(request.headers), query: { disableRefresh: response === undefined }, returnHeaders: true,
    });
    if (!result.response || !await options.isAccountReady(result.response.user.id)) return null;
    if (response) writeCookies(response, result.headers);
    return {
      accountId: result.response.user.id,
      sessionId: result.response.session.id,
      email: result.response.user.email,
    };
  }

  async function protectAccount(request: Request, response: Response): Promise<FreeAuthSession | null> {
    const session = await readSession(request);
    if (!session) {
      response.status(401).json({ error: 'UNAUTHENTICATED' });
      return null;
    }
    if (request.get('x-pdfit-account') !== session.accountId) {
      response.status(409).json({ error: 'ACCOUNT_MISMATCH' });
      return null;
    }
    return session;
  }

  async function activateSession(
    request: Request,
    response: Response,
    result: { headers: Headers; response: { user: { id: string; email: string } } },
  ): Promise<void> {
    const { auth } = provider(request);
    const sessionHeaders = requestCookies(result.headers);
    let ready = false;
    try {
      if (!await options.isAccountReady(result.response.user.id)) {
        await options.provisionAccount(result.response.user.id);
      }
      ready = await options.isAccountReady(result.response.user.id);
    } finally {
      if (!ready) await auth.api.signOut({ headers: sessionHeaders });
    }
    if (!ready) throw new Error('PDFit account database is not ready.');
    writeCookies(response, result.headers);
    response.json({ accountId: result.response.user.id, email: result.response.user.email });
  }

  router.use((request, response, next) => {
    response.set('Cache-Control', 'no-store');
    const match = getProvider(request);
    if (!match ||
        (request.method !== 'GET' && request.method !== 'HEAD' && request.get('origin') !== match.origin.origin)) {
      response.status(403).json({ error: 'ORIGIN_REQUIRED' });
      return;
    }
    next();
  });
  router.use(json({ limit: '8kb' }));

  router.post('/sign-up/email', run(async (request, response) => {
    const email = readEmail(request.body?.email);
    const password = readPassword(request.body?.password);
    if (!email || !password) {
      response.status(400).json({ error: 'INVALID_SIGNUP' });
      return;
    }
    if (!await limit(request, response, 'signup', email)) return;

    const { auth } = provider(request);
    try {
      const result = await withAccountCreationLock(options.pool, async () => {
        if (options.isRegistrationOpen && !await options.isRegistrationOpen()) return 'unavailable';
        if (await registrationReserved(email)) return 'reserved';
        return auth.api.signUpEmail({
          body: { email, password, name: 'PDFit', rememberMe: true },
          headers: fromNodeHeaders(request.headers), returnHeaders: true,
        });
      });
      if (result === 'unavailable') {
        response.status(503).json({ error: 'SIGNUP_UNAVAILABLE' });
        return;
      }
      if (result === 'reserved') {
        response.status(409).json({ error: 'EMAIL_IN_USE' });
        return;
      }
      await activateSession(request, response, result);
    } catch (error) {
      if (error instanceof AccountCreationBusy) {
        response.set('Retry-After', '1').status(429).json({ error: 'TRY_LATER' });
        return;
      }
      if (!isCredentialError(error)) throw error;
      response.status(400).json({ error: 'INVALID_SIGNUP' });
    }
  }));

  router.post('/sign-in/email', run(async (request, response) => {
    const email = readEmail(request.body?.email);
    const password = readPassword(request.body?.password, 1);
    if (!email || !password) {
      response.status(401).json({ error: 'INVALID_CREDENTIALS' });
      return;
    }
    if (!await limit(request, response, 'login', email)) return;

    try {
      const { auth } = provider(request);
      const result = await auth.api.signInEmail({
        body: { email, password, rememberMe: true },
        headers: fromNodeHeaders(request.headers), returnHeaders: true,
      });
      await activateSession(request, response, result);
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
    response.json({ accountId: session.accountId, email: session.email,
      ...(options.importBrowserSettings?.(session.accountId) && { importBrowserSettings: true }) });
  }));

  router.post('/sign-out', run(async (request, response) => {
    const session = await protectAccount(request, response);
    if (!session) return;
    const { auth } = provider(request);
    const result = await auth.api.signOut({ headers: fromNodeHeaders(request.headers), returnHeaders: true });
    await options.onSessionsRevoked?.({ accountId: session.accountId, onlySessionId: session.sessionId });
    writeCookies(response, result.headers);
    response.status(204).end();
  }));

  router.post('/change-password', run(async (request, response) => {
    const session = await protectAccount(request, response);
    if (!session) return;
    const currentPassword = readPassword(request.body?.currentPassword, 1);
    const newPassword = readPassword(request.body?.newPassword);
    if (!newPassword || currentPassword === newPassword) {
      response.status(400).json({ error: 'INVALID_NEW_PASSWORD' });
      return;
    }
    if (!currentPassword) {
      response.status(401).json({ error: 'INVALID_CREDENTIALS' });
      return;
    }
    if (!await limit(request, response, 'account', session.email)) return;
    const { auth } = provider(request);
    try {
      const result = await auth.api.changePassword({
        headers: fromNodeHeaders(request.headers), returnHeaders: true,
        body: { currentPassword, newPassword, revokeOtherSessions: true },
      });
      await options.onSessionsRevoked?.({ accountId: session.accountId });
      writeCookies(response, result.headers);
      response.status(204).end();
    } catch (error) {
      if (!isCredentialError(error)) throw error;
      response.status(401).json({ error: 'INVALID_CREDENTIALS' });
    }
  }));

  router.post('/delete-account', run(async (request, response) => {
    const session = await protectAccount(request, response);
    if (!session) return;
    if (!options.beginAccountDeletion || !options.deleteAccount) {
      response.status(503).json({ error: 'ACCOUNT_DELETION_UNAVAILABLE' });
      return;
    }
    const password = readPassword(request.body?.password, 1);
    if (!password) {
      response.status(401).json({ error: 'INVALID_CREDENTIALS' });
      return;
    }
    if (!await limit(request, response, 'account', session.email)) return;
    const { auth } = provider(request);
    try {
      const result = await auth.api.deleteUser({
        headers: fromNodeHeaders(request.headers), returnHeaders: true, body: { password },
      });
      writeCookies(response, result.headers);
      response.status(204).end();
    } catch (error) {
      if (!isCredentialError(error)) throw error;
      response.status(401).json({ error: 'INVALID_CREDENTIALS' });
    }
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
