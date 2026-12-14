import { BOOK_SHARING_PATH } from '@pdfit/pdfit/common/protocol/book-sharing';
import { accountScopedResourceUrl } from '@pdfit/pdfit/client/viewer';

export class ShareRequestError extends Error {
  constructor(readonly code: string) { super(code); }
}

export async function changeShare(path: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown) {
  const response = await fetch(accountScopedResourceUrl(BOOK_SHARING_PATH + path), {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  return verify(response);
}

async function verify(response: Response) {
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    throw new ShareRequestError(body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
      ? body.error : 'SHARE_FAILED');
  }
  return response;
}

export async function readShare<T>(path: string, parse: (value: unknown) => T | null, signal?: AbortSignal): Promise<T> {
  const response = await verify(await fetch(accountScopedResourceUrl(BOOK_SHARING_PATH + path), { signal }));
  const data = parse(await response.json());
  if (!data) throw new ShareRequestError('SHARE_FAILED');
  return data;
}
