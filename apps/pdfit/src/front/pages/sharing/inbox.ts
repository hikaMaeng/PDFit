import { useSyncExternalStore } from 'react';
import { parseInbox, type InboxBook } from '@pdfit/pdfit/common/protocol/book-sharing';
import { readShare } from './api';

type SenderGroup = { id: string; email: string; books: InboxBook[] };
type InboxState = { loading: boolean; failed: boolean; senders: SenderGroup[] };

let state: InboxState = { loading: true, failed: false, senders: [] };
const subscribers = new Set<() => void>();
let request: AbortController | undefined;

function publish(next: InboxState) {
  state = next;
  for (const subscriber of subscribers) subscriber();
}

export function invalidateInbox() {
  request?.abort();
  request = undefined;
  refreshInbox();
}

export function refreshInbox() {
  if (request) return;
  const controller = request = new AbortController();
  void readShare('/library', parseInbox, controller.signal).then(({ incoming }) => {
    if (controller.signal.aborted) return;
    const groups = new Map<string, SenderGroup>();
    for (const book of incoming) {
      let group = groups.get(book.from);
      if (!group) {
        group = { id: book.from, email: book.fromEmail, books: [] };
        groups.set(book.from, group);
      }
      group.books.push(book);
    }
    publish({ loading: false, failed: false, senders: [...groups.values()].sort((a, b) => a.email.localeCompare(b.email)) });
  }).catch(() => {
    if (!controller.signal.aborted) publish({ senders: [], loading: false, failed: true });
  }).finally(() => {
    if (request === controller) request = undefined;
  });
}

function subscribe(change: () => void) {
  subscribers.add(change);
  if (subscribers.size === 1) {
    window.addEventListener('focus', refreshInbox);
    window.addEventListener('folders-changed', refreshInbox);
    refreshInbox();
  }
  return () => {
    subscribers.delete(change);
    if (subscribers.size) return;
    window.removeEventListener('focus', refreshInbox);
    window.removeEventListener('folders-changed', refreshInbox);
    request?.abort();
    request = undefined;
  };
}

export function useSharedInbox() {
  return useSyncExternalStore(subscribe, () => state);
}
