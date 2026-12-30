export function elapsedClock(startedAt: number) {
  const seconds = () => Math.max(0, Math.floor((performance.now() - startedAt) / 1000));
  const subscribe = (notify: () => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const elapsed = Math.max(0, performance.now() - startedAt);
      timer = setTimeout(schedule, 1000 - elapsed % 1000);
      notify();
    };
    document.addEventListener('visibilitychange', schedule);
    schedule();
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  };
  return { seconds, subscribe };
}
