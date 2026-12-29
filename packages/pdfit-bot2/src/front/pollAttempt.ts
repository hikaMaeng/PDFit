// /next may claim a command but cannot start it. Repeating this one request
// with the original consumer is safe until /begin. Never time out model work.
export async function pollAttempt<T>(parent: AbortSignal, read: (signal: AbortSignal) => Promise<T>, timeout = 12_000) {
  const controller = new AbortController();
  const abort = () => controller.abort(parent.reason);
  parent.throwIfAborted();
  parent.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await read(controller.signal);
  } catch (error) {
    parent.throwIfAborted();
    // The caller treats network TypeErrors as retryable, with a three-retry limit.
    if (controller.signal.aborted) throw new TypeError('Viewer progress request timed out.');
    throw error;
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', abort);
  }
}
