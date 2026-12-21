import { accountScopedName, onPdfitBrowserAccountConfigured } from './browserAccount.js';
import { Emitter } from './page-translation/Emitter.js';

const key = 'pdfit.library.view';
type View = 'list' | 'covers';

function readView(): View {
  try { return localStorage.getItem(accountScopedName(key)) === 'covers' ? 'covers' : 'list'; }
  catch { return 'list'; }
}

class LibraryViewPreference extends Emitter {
  view = readView();

  constructor() {
    super();
    if (typeof window === 'undefined') return;
    onPdfitBrowserAccountConfigured(() => this.apply(readView()));
    window.addEventListener('storage', event => {
      if (event.key === null || event.key === accountScopedName(key)) this.apply(readView());
    });
  }

  select = (view: View) => {
    try { localStorage.setItem(accountScopedName(key), view); } catch { /* Keep the current tab usable. */ }
    this.apply(view);
  };

  private apply(view: View) {
    if (view === this.view) return;
    this.view = view;
    this.emit();
  }
}

export const libraryViewPreference = new LibraryViewPreference();
