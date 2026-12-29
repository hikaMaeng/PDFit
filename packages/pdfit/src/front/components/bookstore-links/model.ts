import { parseBookstoreLinks, type BookstoreLinksResponse, type UpdateBookstoreLinksRequest } from '../../../common/protocol/bookstore-links/index.js';
import { sameSnapshot } from '../../model/sameSnapshot.js';
import { scheduleVisiblePoll } from '../../model/visiblePoll.js';

interface Lookup {
  data?: BookstoreLinksResponse | null;
  listeners: Set<() => void>;
  controller: AbortController;
  cancelPoll?: () => void;
}

const lookups = new Map<string, Lookup>();
const completed = new Map<string, BookstoreLinksResponse>();

function publish(url: string, data: BookstoreLinksResponse) {
  const lookup = lookups.get(url);
  const previous = completed.get(url) ?? lookup?.data;
  if (previous && sameSnapshot(previous, data)) data = previous;
  if (data.matches.yes24 !== undefined && data.matches.kyobo !== undefined) {
    completed.set(url, data);
    if (completed.size > 256) {
      const oldest = completed.keys().next().value;
      if (oldest !== undefined) completed.delete(oldest);
    }
  } else {
    completed.delete(url);
  }
  if (!lookup) return;
  lookup.data = data;
  if (previous !== data) for (const listener of lookup.listeners) listener();
  lookup.cancelPoll?.();
  if (data.polling && !completed.has(url)) {
    lookup.cancelPoll = scheduleVisiblePoll(() => { void read(url, lookup, 'GET'); }, 2_000);
  }
}

async function read(url: string, lookup: Lookup, method: 'POST' | 'GET'): Promise<void> {
  const { signal } = lookup.controller;
  try {
    const response = await fetch(url, { method, signal });
    if (!response.ok) throw new Error(`Bookstore links returned HTTP ${response.status}`);
    const data = parseBookstoreLinks(await response.json());
    if (!data) throw new Error('Invalid bookstore links response');
    if (!signal.aborted) publish(url, data);
  } catch {
    if (!signal.aborted && lookup.data === undefined) {
      lookup.data = null;
      for (const listener of lookup.listeners) listener();
    }
  }
}

export const bookstoreLinksModel = {
  get: (url: string) => completed.get(url) ?? lookups.get(url)?.data,
  refreshVisible() {
    // Only recheck resolved links. Pending lookups already poll, and a GET starts no searches.
    for (const [url, lookup] of lookups) {
      if (!completed.has(url) || !lookup.data) continue;
      lookup.controller.abort();
      lookup.controller = new AbortController();
      void read(url, lookup, 'GET');
    }
  },
  subscribe(url: string, listener: () => void) {
    let lookup = lookups.get(url);
    if (!lookup) {
      lookup = { listeners: new Set(), controller: new AbortController() };
      lookups.set(url, lookup);
      void read(url, lookup, 'POST');
    }
    const current = lookup;
    current.listeners.add(listener);
    return () => {
      current.listeners.delete(listener);
      if (current.listeners.size > 0) return;
      current.controller.abort();
      current.cancelPoll?.();
      lookups.delete(url);
    };
  },
  async save(url: string, changes: UpdateBookstoreLinksRequest) {
    const response = await fetch(url, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes),
    });
    if (!response.ok) throw new Error(`Bookstore links returned HTTP ${response.status}`);
    const data = parseBookstoreLinks(await response.json());
    if (!data) throw new Error('Invalid bookstore links response');
    const lookup = lookups.get(url);
    if (lookup) {
      // A GET started before the save can still carry the old values.
      lookup.controller.abort();
      lookup.controller = new AbortController();
      lookup.cancelPoll?.();
    }
    publish(url, data);
  },
};
