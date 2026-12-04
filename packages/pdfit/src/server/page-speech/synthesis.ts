import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { aiModelTimeoutMs } from '../../common/protocol/ai-model/index.js';
import { PAGE_SPEECH_MAX_AUDIO_BYTES, PAGE_SPEECH_MEDIA_TYPE, type PageSpeechProgress } from '../../common/protocol/ocr/speech.js';

export type SpeechEndpoint = {
  baseUrl: string;
  model: string;
  voice: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
};

const MAX_LOOKAHEAD = 3;
// Give the first sentence its own turn in Voice's opening batch when its worker is warm.
const OPENING_HEAD_START_MS = 650;

export async function streamPageSpeech(
  sentences: readonly string[],
  speech: SpeechEndpoint,
  request: typeof fetch,
  client: AbortSignal,
  send: (chunk: Buffer, signal: AbortSignal) => void | Promise<void>,
  finishChunk?: (signal: AbortSignal) => void | Promise<void>,
  progress?: (event: PageSpeechProgress) => void,
) {
  const url = new URL(speech.baseUrl);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/audio/speech`;
  const headers = new Headers(speech.headers);
  headers.set('Content-Type', 'application/json');
  headers.set('Accept', PAGE_SPEECH_MEDIA_TYPE);
  const siblings = new AbortController();
  const timeout = AbortSignal.timeout(speech.timeoutMs ?? aiModelTimeoutMs());
  const signal = AbortSignal.any([client, timeout, siblings.signal]);
  signal.throwIfAborted();
  const qwenOpeningPriority = /^qwen3-tts-(?:1\.7|0\.6)b-base$/.test(speech.model);
  const segments = sentences.map((input, index) => ({
    input,
    index,
    firstAudio: index === 0 && qwenOpeningPriority,
    audio: new Readable({ read() {} }),
  }));
  let size = 0;

  // The page limit bounds all audio, including out-of-order bytes held for later segments.
  async function synthesize(segment: typeof segments[number]) {
    signal.throwIfAborted();
    const response = request(url.toString(), {
      method: 'POST', headers, signal,
      body: JSON.stringify({
        model: speech.model,
        voice: speech.voice,
        input: segment.input,
        response_format: 'mp3',
        ...(segment.firstAudio ? { priority: 'first_audio' } : {}),
      }),
    });
    progress?.({ type: 'progress', index: segment.index, state: 'requested' });
    const audio = await response;
    if (!audio.ok || audio.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== PAGE_SPEECH_MEDIA_TYPE || !audio.body) {
      await audio.body?.cancel();
      console.warn('[page-speech] Unexpected synthesis response', audio.status);
      throw new Error('Unexpected synthesis response');
    }

    let received = false;
    for await (const chunk of Readable.fromWeb(audio.body as Parameters<typeof Readable.fromWeb>[0], { signal })) {
      signal.throwIfAborted();
      if (!chunk.length) continue;
      received = true;
      size += chunk.length;
      if (size > PAGE_SPEECH_MAX_AUDIO_BYTES) throw new Error('Page speech audio exceeded the limit');
      segment.audio.push(chunk);
    }
    signal.throwIfAborted();
    if (!received) throw new Error('Empty synthesis response');
    progress?.({ type: 'progress', index: segment.index, state: 'received' });
    segment.audio.push(null);
  }

  const tasks: Promise<void>[] = [];
  let next = 0;
  const fill = (limit: number) => {
    while (!signal.aborted && next < segments.length && next < limit) {
      const segment = segments[next++];
      tasks.push(synthesize(segment).catch((error: unknown) => {
        if (!signal.aborted) progress?.({ type: 'progress', index: segment.index, state: 'failed' });
        siblings.abort(error);
      }));
    }
  };
  const closeQueues = () => { for (const segment of segments) segment.audio.destroy(); };
  signal.addEventListener('abort', closeQueues, { once: true });
  fill(1);
  const opening = new AbortController();
  const kickoff = segments.length > 1 ? delay(OPENING_HEAD_START_MS, undefined, {
    signal: AbortSignal.any([signal, opening.signal]),
  }).then(() => fill(MAX_LOOKAHEAD), () => undefined) : Promise.resolve();

  try {
    for (const [index, segment] of segments.entries()) {
      for await (const chunk of segment.audio) {
        signal.throwIfAborted();
        await send(chunk, signal);
      }
      signal.throwIfAborted();
      await finishChunk?.(signal);
      fill(index + 1 + MAX_LOOKAHEAD);
    }
    signal.throwIfAborted();
  } catch (error) {
    if (!signal.aborted) siblings.abort(error);
    throw signal.reason;
  } finally {
    opening.abort();
    await kickoff;
    await Promise.allSettled(tasks);
    signal.removeEventListener('abort', closeQueues);
  }
}
