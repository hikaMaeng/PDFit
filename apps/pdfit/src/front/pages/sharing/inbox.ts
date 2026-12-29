import { useSyncExternalStore } from 'react';
import { parseInbox, type InboxBook } from '@pdfit/pdfit/common/protocol/book-sharing';
import { readShare } from './api';

type SenderGroup = { id: string; email: string; books: InboxBook[] };
type InboxState = { loading: boolean; failed: boolean; senders: SenderGroup[] };

let state: InboxState = { loading: true, failed: false, senders: [] };
const subscribers = new Set<() => void>();
let request: { controller: AbortController; result: Promise<InboxBook[]> } | undefined;

function publish(next: InboxState) {
  if (state.loading === next.loading && state.failed === next.failed && state.senders === next.senders) return;
  state = next;
  for (const subscriber of subscribers) subscriber();
}

export function invalidateInbox() {
  cancelInbox();
  refreshInbox();
}

function cancelInbox() {
  request?.controller.abort();
  request = undefined;
}

export function refreshInbox() {
  void readInbox().catch(() => { /* readInbox already updated the error state. */ });
}

// The sidebar and the selected sender both refresh on focus.
export function readInbox(): Promise<InboxBook[]> {
  if (request) return request.result;
  const controller = new AbortController();
  const result = readShare('/library', parseInbox, controller.signal).then(({ incoming }) => {
    controller.signal.throwIfAborted();
    const groups = new Map<string, SenderGroup>();
    for (const book of incoming) {
      let group = groups.get(book.from);
      if (!group) {
        group = { id: book.from, email: book.fromEmail, books: [] };
        groups.set(book.from, group);
      }
      group.books.push(book);
    }
    const previous = new Map(state.senders.map(group => [group.id, group]));
    const senders = [...groups.values()].sort((a, b) => a.email.localeCompare(b.email)).map(group => {
      const old = previous.get(group.id);
      return old && JSON.stringify(old.books) === JSON.stringify(group.books) ? old : group;
    });
    const same = senders.length === state.senders.length && senders.every((group, i) => state.senders[i] === group);
    publish({ loading: false, failed: false, senders: same ? state.senders : senders });
    return incoming;
  }).catch(error => {
    if (!controller.signal.aborted) publish({ senders: state.senders.length ? [] : state.senders, loading: false, failed: true });
    throw error;
  }).finally(() => {
    if (request?.controller === controller) request = undefined;
  });
  request = { controller, result };
  return result;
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
    cancelInbox();
  };
}

export function useSharedInbox() {
  return useSyncExternalStore(subscribe, () => state);
}
