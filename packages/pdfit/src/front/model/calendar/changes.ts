import { publishWindowSyncMessage, subscribeWindowSyncMessage } from '../windowSync.js';

const topic = 'calendar-changed';
const sender = Math.random().toString(36);

export function changedCalendar(date?: string) {
  if (typeof window === 'undefined') return;
  publishWindowSyncMessage(topic, { sender, date });
}

export function watchCalendarChanges(first: () => string, refresh: () => void) {
  return subscribeWindowSyncMessage<{ sender: string; date?: string }>(topic, change => {
    if (!change || change.sender === sender) return;
    if (change.date !== undefined && (typeof change.date !== 'string' || !change.date.startsWith(first().slice(0, 8)))) return;
    refresh();
  });
}

export function observeCalendar(calendar: { first: string; refresh: () => Promise<void>; onMount?: () => Promise<void> }) {
  let timer: number | undefined;
  let generation = 0;
  const refresh = async (initial = false) => {
    if (document.hidden) return;
    const request = ++generation;
    await (initial && calendar.onMount ? calendar.onMount() : calendar.refresh());
    // Other devices have no local message channel. Check only after a quiet, visible interval.
    if (generation === request && !document.hidden) timer = window.setTimeout(refresh, 30000);
  };
  const schedule = () => {
    generation++;
    window.clearTimeout(timer);
    // Focus and visibility often arrive together. Merge them with nearby reading reports.
    if (!document.hidden) timer = window.setTimeout(refresh, 100);
  };
  const unsubscribe = watchCalendarChanges(() => calendar.first, schedule);
  window.addEventListener('focus', schedule);
  document.addEventListener('visibilitychange', schedule);
  void refresh(true);
  return () => {
    generation++;
    window.clearTimeout(timer);
    window.removeEventListener('focus', schedule);
    document.removeEventListener('visibilitychange', schedule);
    unsubscribe();
  };
}
