import { Readable } from 'node:stream';
import { aiModelTimeoutMs } from '../../common/protocol/ai-model/index.js';
import { PAGE_SPEECH_MAX_AUDIO_BYTES, PAGE_SPEECH_MEDIA_TYPE } from '../../common/protocol/ocr/speech.js';

export type SpeechEndpoint = {
  baseUrl: string;
  model: string;
  voice: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
};

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });
const MAX_PARALLEL_REQUESTS = 4;

function splitPageSpeech(text: string) {
  const parts = Array.from(sentences.segment(text), ({ segment }) => segment).filter((segment) => segment.trim());
  const count = Math.min(MAX_PARALLEL_REQUESTS, Math.max(1, Math.floor(parts.length / 2)));
  return Array.from({ length: count }, (_, index) => parts.slice(
    Math.floor(index * parts.length / count), Math.floor((index + 1) * parts.length / count),
  ).join('').trim());
}

export async function streamPageSpeech(
  text: string,
  speech: SpeechEndpoint,
  request: typeof fetch,
  client: AbortSignal,
  send: (chunk: Buffer, signal: AbortSignal) => void | Promise<void>,
) {
  const url = new URL(speech.baseUrl);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/audio/speech`;
  const headers = new Headers(speech.headers);
  headers.set('Content-Type', 'application/json');
  headers.set('Accept', PAGE_SPEECH_MEDIA_TYPE);
  const siblings = new AbortController();
  const timeout = AbortSignal.timeout(speech.timeoutMs ?? aiModelTimeoutMs());
  const signal = AbortSignal.any([client, timeout, siblings.signal]);
  const segments = splitPageSpeech(text).map((input) => ({ input, audio: new Readable({ read() {} }) }));
  let size = 0;

  // The page limit bounds all audio, including out-of-order bytes held for later segments.
  const tasks = segments.map(async (segment) => {
    signal.throwIfAborted();
    const audio = await request(url.toString(), {
      method: 'POST', headers, signal,
      body: JSON.stringify({ model: speech.model, voice: speech.voice, input: segment.input, response_format: 'mp3' }),
    });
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
    segment.audio.push(null);
  });
  const output = (async () => {
    for (const segment of segments) {
      for await (const chunk of segment.audio) {
        signal.throwIfAborted();
        await send(chunk, signal);
      }
    }
  })();

  try {
    await Promise.all([...tasks, output]);
    signal.throwIfAborted();
  } catch (error) {
    siblings.abort();
    for (const segment of segments) segment.audio.destroy();
    await Promise.allSettled([...tasks, output]);
    throw error;
  }
}
