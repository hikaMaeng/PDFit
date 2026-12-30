export const MAX_SSE_FRAME_LENGTH = 2 * 1024 * 1024;

function abortable<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  let onAbort: () => void;
  return new Promise<T>((resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    void pending.then(resolve, reject);
  }).finally(() => signal.removeEventListener('abort', onAbort));
}

/** Reads SSE data fields, including split UTF-8, CRLF and multi-line events. */
export async function* readServerSentData(body: ReadableStream<Uint8Array>, signal?: AbortSignal,
  onActivity?: () => void): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let data: string[] = [];
  let dataLength = 0;
  let ended = false;
  try {
    while (!ended) {
      signal?.throwIfAborted();
      const chunk = await abortable(reader.read(), signal);
      signal?.throwIfAborted();
      ended = chunk.done;
      if (chunk.value?.length) onActivity?.(); // Includes comment-only keepalives.
      pending += decoder.decode(chunk.value, { stream: !ended });
      const breaks = /\r\n|\r|\n/g;
      let start = 0;
      for (let match = breaks.exec(pending); match; match = breaks.exec(pending)) {
        // A CR at the end of a chunk may be the first byte of CRLF.
        if (!ended && match[0] === '\r' && breaks.lastIndex === pending.length) break;
        const line = pending.slice(start, match.index);
        start = breaks.lastIndex;
        if (line.length > MAX_SSE_FRAME_LENGTH) throw new Error('SSE line exceeds the size limit');
        if (!line) {
          if (data.length) {
            yield data.join('\n');
            signal?.throwIfAborted();
          }
          data = [];
          dataLength = 0;
        } else if (line === 'data' || line.startsWith('data:')) {
          const value = line.slice(5).replace(/^ /, '');
          dataLength += value.length + 1;
          if (dataLength > MAX_SSE_FRAME_LENGTH) throw new Error('SSE frame exceeds the size limit');
          data.push(value);
        }
      }
      pending = pending.slice(start);
      if (pending.length > MAX_SSE_FRAME_LENGTH) throw new Error('SSE line exceeds the size limit');
    }
  } finally {
    try {
      if (!ended) {
        const cancellation = reader.cancel(signal?.reason).catch(() => undefined);
        if (!signal?.aborted) await abortable(cancellation, signal);
      }
    } finally {
      reader.releaseLock();
    }
  }
}
