export interface FreeSession {
  accountId: string;
  email: string;
  importBrowserSettings?: boolean;
}

const send = globalThis.fetch.bind(globalThis);

export class AuthRequestError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
  }
}

async function request(path: string, options: { body?: object; account?: string; method?: 'POST' } = {}): Promise<Response> {
  const headers = new Headers({ Accept: 'application/json' });
  if (options.body) headers.set('Content-Type', 'application/json');
  if (options.account) headers.set('X-Pdfit-Account', options.account);
  const response = await send(new URL('/api/auth/' + path, window.location.origin), {
    method: options.method ?? 'GET',
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (response.ok) return response;
  const body = await response.json().catch(() => ({})) as { error?: unknown };
  throw new AuthRequestError(typeof body.error === 'string' ? body.error : 'AUTH_UNAVAILABLE', response.status);
}

async function session(response: Response): Promise<FreeSession> {
  const body = await response.json() as Partial<FreeSession>;
  if (typeof body.accountId !== 'string' || !body.accountId || typeof body.email !== 'string' || !body.email) {
    throw new AuthRequestError('AUTH_UNAVAILABLE', 503);
  }
  return { accountId: body.accountId, email: body.email, importBrowserSettings: body.importBrowserSettings === true };
}

export async function getSession(): Promise<FreeSession | null> {
  try {
    return await session(await request('get-session'));
  } catch (error) {
    if (error instanceof AuthRequestError && error.status === 401 && error.code === 'UNAUTHENTICATED') return null;
    throw error;
  }
}

export async function signIn(email: string, password: string): Promise<FreeSession> {
  return session(await request('sign-in/email', { method: 'POST', body: { email, password } }));
}

export async function signUp(email: string, password: string): Promise<FreeSession> {
  return session(await request('sign-up/email', { method: 'POST', body: { email, password } }));
}

export async function signOut(account: string): Promise<void> {
  await request('sign-out', { method: 'POST', account });
}

export async function changePassword(account: string, currentPassword: string, newPassword: string): Promise<void> {
  await request('change-password', { method: 'POST', account, body: { currentPassword, newPassword } });
}

export async function deleteAccount(account: string, password: string): Promise<void> {
  await request('delete-account', { method: 'POST', account, body: { password } });
}
