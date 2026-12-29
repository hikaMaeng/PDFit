export type PostTheme = 'system' | 'light' | 'dark';
const key = 'pdfit.post.theme';

// Public links have no account scope. Keep this preference separate from the library.
export function createPostAppearance(browser: Window) {
  const media = browser.matchMedia('(prefers-color-scheme: dark)');
  const read = (): PostTheme => {
    try {
      const value = browser.localStorage.getItem(key);
      if (value === 'light' || value === 'dark') return value;
    } catch { /* Storage may be blocked for guests. */ }
    return 'system';
  };
  let choice = read();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  const sync = (event: StorageEvent) => {
    if (event.key === key || event.key === null) {
      choice = read();
      notify();
    }
  };
  const mode = () => choice === 'system' ? (media.matches ? 'dark' : 'light') : choice;
  return {
    mode,
    get choice() { return choice; },
    snapshot: () => choice + ':' + mode(),
    subscribe(listener: () => void) {
      if (!listeners.size) {
        choice = read();
        media.addEventListener('change', notify);
        browser.addEventListener('storage', sync);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          media.removeEventListener('change', notify);
          browser.removeEventListener('storage', sync);
        }
      };
    },
    select(value: PostTheme) {
      if (choice === value) return;
      choice = value;
      try {
        if (value === 'system') browser.localStorage.removeItem(key);
        else browser.localStorage.setItem(key, value);
      } catch { /* Keep the choice for this page. */ }
      notify();
    },
  };
}

export type PostAppearance = ReturnType<typeof createPostAppearance>;
