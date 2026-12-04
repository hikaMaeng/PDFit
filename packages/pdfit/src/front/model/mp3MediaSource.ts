import { PAGE_SPEECH_MEDIA_TYPE } from '../../common/protocol/ocr/speech.js';

async function waitForMediaEvent(target: EventTarget, event: string, signal: AbortSignal, start?: () => void) {
  signal.throwIfAborted();
  const listeners = new AbortController();
  const options = { once: true, signal: listeners.signal };
  try {
    await new Promise<void>((resolve, reject) => {
      const failed = () => reject(new Error(`Audio stream failed before ${event}`));
      target.addEventListener(event, () => resolve(), options);
      target.addEventListener('error', failed, options);
      target.addEventListener('abort', failed, options);
      signal.addEventListener('abort', () => reject(signal.reason), options);
      start?.();
    });
  } finally {
    listeners.abort();
  }
}

export function createMp3MediaSource(signal: AbortSignal) {
  const source = new MediaSource();
  const url = URL.createObjectURL(source);
  let buffer: SourceBuffer | undefined;

  return {
    url,
    async append(chunk: Uint8Array<ArrayBuffer>) {
      if (!buffer) {
        if (source.readyState !== 'open') await waitForMediaEvent(source, 'sourceopen', signal);
        buffer = source.addSourceBuffer(PAGE_SPEECH_MEDIA_TYPE);
      }
      const current = buffer;
      await waitForMediaEvent(current, 'updateend', signal, () => current.appendBuffer(chunk));
      const ranges = current.buffered;
      return ranges.length ? { firstDuration: ranges.end(0) - ranges.start(0), end: ranges.end(ranges.length - 1) }
        : { firstDuration: 0, end: 0 };
    },
    finish() { source.endOfStream(); },
  };
}
