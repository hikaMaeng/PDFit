export const LIBRARY_ENTRY = '/recent-books';
const APP_PATHS = /^\/(?:post|viewer|folder|bookmarks|tag|tag-index|untagged|favorites|recent-books|settings|search|drive|shared-books)(?:\/|$)/;

export function safeReturnPath(value: string | null, accountId?: string): string {
  if (!value || value[0] !== '/' || value.startsWith('//') || /[\\\x00-\x20]/.test(value)) return LIBRARY_ENTRY;
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin || !APP_PATHS.test(url.pathname)) return LIBRARY_ENTRY;
    const scopes = url.searchParams.getAll('pdfitAccount');
    if (accountId && scopes.some((scope) => scope !== accountId)) return LIBRARY_ENTRY;
    return url.pathname + url.search + url.hash;
  } catch {
    return LIBRARY_ENTRY;
  }
}

export function loginPath(): string {
  const returnTo = safeReturnPath(window.location.pathname + window.location.search + window.location.hash);
  return returnTo === LIBRARY_ENTRY ? '/login' : '/login?' + new URLSearchParams({ returnTo });
}
