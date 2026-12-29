import { scopeViewerAi } from '@pdfit/pdfit/front/viewer/aiLifetime';
import { getSession, type FreeSession } from './api';
import { readerTiming } from './readerTiming';
import { clearDeletedAccountData, startReadCache } from './cache';
import { loginPath } from './path';

const SESSION_CHANGED_KEY = 'pdfit.free.session.changed';
const ACCOUNT_HEADER = 'X-Pdfit-Account';
const accountQuery = 'pdfitAccount';

let currentSession: FreeSession | null = null;
let stopRequests: (() => void) | undefined;

export function activeSession(): FreeSession {
  if (!currentSession) throw new Error('PDFit account scope is not initialized.');
  return currentSession;
}

export function notifySessionChanged(): void {
  try {
    window.localStorage.setItem(SESSION_CHANGED_KEY, String(Date.now()) + Math.random());
  } catch { /* Visible pages also verify the session on focus and periodically. */ }
}

export async function finishAccountDeletion(accountId: string): Promise<void> {
  stopRequests?.();
  try {
    window.localStorage.setItem(SESSION_CHANGED_KEY, 'deleted:' + accountId);
    window.localStorage.removeItem(SESSION_CHANGED_KEY);
  } catch { /* Other tabs also recheck on focus. */ }
  await clearDeletedAccountData(accountId);
  window.location.replace(loginPath());
}

export function leaveAccount(): void {
  stopRequests?.();
  window.location.replace(loginPath());
}

function scopedApiUrl(input: RequestInfo | URL): URL | null {
  const raw = typeof input === 'string' || input instanceof URL ? input : input.url;
  const url = new URL(raw, window.location.origin);
  return url.origin === window.location.origin && url.pathname.startsWith('/api/')
      && !url.pathname.startsWith('/api/auth/') ? url : null;
}

async function scopeWasRejected(response: Response): Promise<boolean> {
  if (response.status !== 401 && response.status !== 409) return false;
  const value = await response.clone().json().catch(() => ({})) as { error?: unknown };
  return value.error === 'AUTH_REQUIRED' || value.error === 'UNAUTHENTICATED' || value.error === 'ACCOUNT_MISMATCH';
}

export function startAccountScope(session: FreeSession, root: HTMLElement): void {
  currentSession = session;
  const abort = new AbortController();
  const cache = startReadCache(session.accountId);
  const measure = new URLSearchParams(window.location.search).get('pdfitTiming') === '1' ? readerTiming() : undefined;
  const send = window.fetch.bind(window);
  const NativeEventSource = window.EventSource;
  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  const xhrScoped = new WeakSet<XMLHttpRequest>();
  const reads = new Set<XMLHttpRequest>();
  const events = new Set<EventSource>();
  let verifyInFlight: Promise<void> | undefined;
  let checkVersion = 0;

  const verify = () => {
    if (abort.signal.aborted || verifyInFlight) return;
    const version = checkVersion;
    verifyInFlight = getSession().then((checked) => {
      if (abort.signal.aborted || version !== checkVersion) return;
      if (checked?.accountId !== session.accountId) leaveAccount();
      else if (!document.hidden) root.hidden = false;
    }).catch(() => {
      // A page returning from the background stays hidden until it can confirm its account.
    }).finally(() => {
      verifyInFlight = undefined;
      if (version !== checkVersion) verify();
    });
  };
  const hideUntilChecked = () => {
    root.hidden = true;
    checkVersion += 1;
    if (!document.hidden) verify();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === SESSION_CHANGED_KEY && event.newValue === 'deleted:' + session.accountId) {
      stopRequests?.();
      void clearDeletedAccountData(session.accountId).finally(() => window.location.replace(loginPath()));
    } else if (event.key === SESSION_CHANGED_KEY || event.key === null) hideUntilChecked();
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) hideUntilChecked();
  };
  const onPageHide = (event: PageTransitionEvent) => {
    if (event.persisted) root.hidden = true;
  };

  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', hideUntilChecked);
  const interval = window.setInterval(() => {
    if (!document.hidden) verify();
  }, 30_000);

  window.fetch = async (input, init) => {
    const url = scopedApiUrl(input);
    if (!url) return send(input, init);
    const request = new Request(input, init);
    const headers = new Headers(request.headers);
    headers.set(ACCOUNT_HEADER, session.accountId);
    const viewer = scopeViewerAi(request.method, url.pathname, headers);
    const received = measure?.begin(request, headers);
    // Yield only for a real validator. Otherwise React can flush the popup before the GET starts.
    const hint = cache?.hint(request, headers);
    const remember = hint ? await hint.catch(() => undefined) : undefined;
    const response = await send(request, { headers, signal: AbortSignal.any(viewer ? [abort.signal, request.signal, viewer] : [abort.signal, request.signal]) });
    received?.(response);
    remember?.(response);
    if (await scopeWasRejected(response)) leaveAccount();
    else if (response.status === 401) verify();
    return response;
  };

  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, input: string | URL, async: boolean = true, username?: string | null, password?: string | null) {
    const url = scopedApiUrl(input);
    xhrScoped.delete(this);
    if (url) url.searchParams.set(accountQuery, session.accountId);
    xhrOpen.call(this, method, url ?? input, async, username, password);
    if (url) {
      xhrScoped.add(this);
      this.setRequestHeader(ACCOUNT_HEADER, session.accountId);
    }
  };
  XMLHttpRequest.prototype.send = function (body) {
    if (xhrScoped.has(this)) {
      if (abort.signal.aborted) {
        this.abort();
        return;
      }
      reads.add(this);
      this.addEventListener('loadend', () => {
        reads.delete(this);
        if (this.status === 401 || this.status === 409) verify();
      }, { once: true });
    }
    xhrSend.call(this, body);
  };

  window.EventSource = class extends NativeEventSource {
    constructor(input: string | URL, init?: EventSourceInit) {
      const url = scopedApiUrl(input);
      if (url) url.searchParams.set(accountQuery, session.accountId);
      super(url ?? input, init);
      if (url) {
        events.add(this);
        this.addEventListener('error', verify);
      }
    }

    close(): void {
      events.delete(this);
      super.close();
    }
  };

  stopRequests = () => {
    root.hidden = true;
    abort.abort();
    measure?.stop();
    cache?.close();
    for (const read of reads) read.abort();
    for (const event of events) event.close();
    window.clearInterval(interval);
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('pagehide', onPageHide);
    document.removeEventListener('visibilitychange', hideUntilChecked);
  };
}
