// Key: none (one value). Scope/lifetime: this document. Bound: one id and one listener per subscribing module.
// Cleared only by a page reload.
let configuredAccountId: string | null = null;
const listeners = new Set<() => void>();

/** Isolates browser-local state by account. Without a call, legacy unscoped names stay in use. */
export function configurePdfitBrowserAccount(accountId: string): void {
  if (!accountId) throw new Error('PDFit browser account id is required.');
  if (configuredAccountId === accountId) return;
  if (configuredAccountId !== null) throw new Error('PDFit browser account cannot change without a page reload.');
  configuredAccountId = accountId;
  for (const listener of listeners) listener();
}

/** Resolve at each use; a name computed at module load would miss the configured account. */
export function accountScopedName(name: string): string {
  return configuredAccountId === null ? name : `${name}.account.${encodeURIComponent(configuredAccountId)}`;
}

/** Lets a module that already opened an unscoped resource reopen it. */
export function onPdfitBrowserAccountConfigured(listener: () => void): void {
  listeners.add(listener);
}

/** Marks a relative same-origin `/api/` URL with the account so the server can reject a mismatching session. */
export function accountScopedResourceUrl(path: string): string {
  if (configuredAccountId === null || !/^\/(?:api|viewer)\//.test(path)) return path;
  const url = new URL(path, 'http://pdfit.invalid');
  // Dot segments can leave /api/, and an existing marker must not be repeated.
  if (!/^\/(?:api|viewer)\//.test(url.pathname) || url.searchParams.has('pdfitAccount')) return path;
  const hashStart = path.indexOf('#');
  const resource = hashStart < 0 ? path : path.slice(0, hashStart);
  const fragment = hashStart < 0 ? '' : path.slice(hashStart);
  return `${resource}${resource.includes('?') ? '&' : '?'}pdfitAccount=${encodeURIComponent(configuredAccountId)}${fragment}`;
}
