import { createPostAppearance } from '@pdfit/pdfit/front/model/postAppearance';
import type { ComponentType } from 'react';
import ReactDOM from 'react-dom/client';
import { pdfitLanguagePreferenceModel } from '@pdfit/pdfit/front/model/languagePreference';
import { getSession, type FreeSession } from './api';
import { accountText, RSC } from './resource';
import { LIBRARY_ENTRY, loginPath, safeReturnPath } from './path';
import { clearOtherReadCaches } from './cache';
import { startAccountScope } from './scope';

export async function bootFreeApp(variant: 'service' | 'viewer', load: (session: FreeSession) => Promise<ComponentType>): Promise<void> {
  const container = document.getElementById('root');
  if (!container) throw new Error('PDFit root is missing.');
  const root = ReactDOM.createRoot(container);
  const retry = () => window.location.reload();
  const t = (key: Parameters<typeof accountText>[1]) => accountText(pdfitLanguagePreferenceModel.language, key);
  root.render(<p role="status">{t(RSC.ACCOUNT_ENTRY_LOADING)}</p>);

  try {
    if (variant === 'service' && /^\/post\/[0-9a-f-]{36}$/.test(window.location.pathname)) {
      const appearance = createPostAppearance(window);
      document.documentElement.style.colorScheme = appearance.mode();
      const { CommentPost } = await import('@pdfit/pdfit/front');
      root.render(<CommentPost appearance={appearance} id={window.location.pathname.slice(6)} />);
      return;
    }
    const session = await getSession();
    if (!session) {
      clearOtherReadCaches();
      if (variant === 'viewer') window.location.replace(loginPath());
      else {
        const { default: EntrySurface } = await import('./EntrySurface');
        root.render(<EntrySurface />);
      }
      return;
    }

    const query = new URLSearchParams(window.location.search);
    if (variant === 'viewer' && query.getAll('pdfitAccount').some((scope) => scope !== session.accountId)) {
      window.location.replace(LIBRARY_ENTRY);
      return;
    }

    if (variant === 'service' && window.location.pathname === '/login') {
      const destination = safeReturnPath(query.get('returnTo'), session.accountId);
      if (destination.match(/^\/(?:post|viewer)(?:[/?#]|$)/)) {
        window.location.replace(destination);
        return;
      }
      window.history.replaceState(null, '', destination);
    } else if (variant === 'service' && ['/', '/index.html'].includes(window.location.pathname)) {
      window.history.replaceState(null, '', LIBRARY_ENTRY);
    }

    if (session.importBrowserSettings) importBrowserSettings(session.accountId);
    startAccountScope(session, container);
    const App = await load(session);
    root.render(<App />);
  } catch {
    root.render(<main>
      <p role="alert">{t(RSC.ACCOUNT_ENTRY_UNAVAILABLE)}</p>
      <button type="button" onClick={retry}>{t(RSC.ACCOUNT_ENTRY_RETRY)}</button>
    </main>);
  }
}

// Copy only preferences from this browser, before loading the signed-in app.
// Histories, session data, book identifiers and credentials never migrate.
export function importBrowserSettings(accountId: string) {
  const suffix = '.account.' + encodeURIComponent(accountId);
  const marker = 'pdfit.settings.imported.v1' + suffix;
  try {
    if (localStorage.getItem(marker)) return;
    for (const key of ['pdfit.language', 'pdfit.color-mode', 'pdfit.viewer.background', 'pdfit.viewer.spreadCover',
      'pdfit.library.view', 'pdfit.tag-input-color', 'pdfit.media.camera.device', 'pdfit.media.microphone.device',
      'pdfit.media.gestureRules.v2', 'pdfit.media.gestureBindings.v1']) {
      const value = localStorage.getItem(key);
      if (value !== null && localStorage.getItem(key + suffix) === null) localStorage.setItem(key + suffix, value);
    }
    localStorage.setItem(marker, '1');
  } catch { /* Storage is optional. */ }
}
