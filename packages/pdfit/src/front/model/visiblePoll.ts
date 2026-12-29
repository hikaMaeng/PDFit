/**
 * Schedule one follow-up read. Hidden tabs retain the deadline, not a running
 * timer. Returning to the tab issues at most one overdue read.
 */
export function scheduleVisiblePoll(task: () => void, delay: number): () => void {
  const page = typeof document === 'undefined' ? undefined : document;
  const due = Date.now() + delay;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  function cancel() {
    active = false;
    clearTimeout(timer);
    page?.removeEventListener('visibilitychange', schedule);
  }
  function run() {
    if (!active || page?.hidden) return;
    cancel();
    task();
  }
  function schedule() {
    clearTimeout(timer);
    if (active && !page?.hidden) timer = setTimeout(run, Math.max(0, due - Date.now()));
  }
  page?.addEventListener('visibilitychange', schedule);
  if (!page?.hidden) timer = setTimeout(run, delay);
  return cancel;
}
