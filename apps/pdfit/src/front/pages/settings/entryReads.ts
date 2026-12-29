// Hand a click's pending or just-completed GET to its tab exactly once.
// Direct URLs, browser navigation and retries always have a normal read path.
export function entryRead<T>(read: () => Promise<T>) {
  let request: Promise<T> | undefined;
  return {
    select(active: boolean) {
      request = active ? read() : undefined;
      // The user may navigate away before the tab subscribes.
      request?.catch(() => {});
    },
    take() {
      const result = request;
      request = undefined;
      return result ?? read();
    },
  };
}
