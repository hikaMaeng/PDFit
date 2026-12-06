import { parseBookstoreLinks, type BookstoreMatches } from '../../../common/protocol/bookstore-links/index.js';

interface Lookup {
  matches: BookstoreMatches;
  listeners: Set<() => void>;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
}

const lookups = new Map<string, Lookup>();
const completed = new Map<string, BookstoreMatches>();

async function read(url: string, lookup: Lookup, method: 'POST' | 'GET'): Promise<void> {
  const { signal } = lookup.controller;
  try {
    const response = await fetch(url, { method, signal });
    if (!response.ok) return;
    const data = parseBookstoreLinks(await response.json());
    if (!data || signal.aborted) return;
    if (data.matches.yes24 !== undefined && data.matches.kyobo !== undefined) {
      completed.set(url, data.matches);
      if (completed.size > 256) {
        const oldest = completed.keys().next().value;
        if (oldest !== undefined) completed.delete(oldest);
      }
    }
    if (data.matches.yes24 !== lookup.matches.yes24 || data.matches.kyobo !== lookup.matches.kyobo) {
      lookup.matches = data.matches;
      for (const listener of lookup.listeners) listener();
    }
    if (data.polling) lookup.timer = setTimeout(() => { void read(url, lookup, 'GET'); }, 2_000);
  } catch {
    // An interrupted request leaves unresolved icons visible until the next hover.
  }
}

export const bookstoreLinksModel = {
  get: (url: string) => completed.get(url) ?? lookups.get(url)?.matches,
  subscribe(url: string, listener: () => void) {
    if (completed.has(url)) return () => {};
    let lookup = lookups.get(url);
    if (!lookup) {
      lookup = { matches: {}, listeners: new Set(), controller: new AbortController() };
      lookups.set(url, lookup);
      void read(url, lookup, 'POST');
    }
    const current = lookup;
    current.listeners.add(listener);
    return () => {
      current.listeners.delete(listener);
      if (current.listeners.size > 0) return;
      current.controller.abort();
      clearTimeout(current.timer);
      lookups.delete(url);
    };
  },
};
