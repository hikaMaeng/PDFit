import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { aiModelTimeoutMs } from '../../common/protocol/ai-model/index.js';
import { PAGE_SPEECH_MAX_AUDIO_BYTES, PAGE_SPEECH_MEDIA_TYPE, PAGE_SPEECH_OPENING_SENTENCES as OPENING_SENTENCES, type PageSpeechProgress } from '../../common/protocol/ocr/speech.js';

export type SpeechEndpoint = {
  baseUrl: string;
  model: string;
  cacheKey?: string;
  voice: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
};

const VOICE_MAX_PARALLEL = 24;
// Give the first sentence its own turn in Voice's opening batch when its worker is warm.
const OPENING_HEAD_START_MS = 650;

async function synthesisParallelism(url: URL, model: string, request: typeof fetch, signal: AbortSignal) {
  // ApiBond exposes the shared Voice route's admission capacity separately from GPU batching.
  const statusUrl = new URL(url);
  statusUrl.pathname = statusUrl.pathname.replace(/\/v1\/audio\/speech$/, '/status');
  if (statusUrl.pathname === url.pathname) return OPENING_SENTENCES;
  try {
    const status = await request(statusUrl.toString(), {
      method: 'GET', signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
      redirect: 'error', headers: { Accept: 'application/json' },
    });
    if (!status.ok || !status.headers.get('content-type')?.includes('application/json')) {
      await status.body?.cancel();
      return OPENING_SENTENCES;
    }
    const data = await status.json() as { models?: Record<string, unknown>; backends?: { id?: string; capacity?: number }[] } | null;
    if (!data?.models || !Object.hasOwn(data.models, model) || !Array.isArray(data.backends)) return OPENING_SENTENCES;
    const capacity = data.backends.find((backend) => backend?.id === 'voice-tts')?.capacity;
    if (capacity && Number.isSafeInteger(capacity) && capacity > 0) return Math.min(capacity, VOICE_MAX_PARALLEL);
  } catch {
    // Direct Voice and other OpenAI-compatible providers may not expose an ApiBond status endpoint.
  }
  return OPENING_SENTENCES;
}

export async function streamPageSpeech(
  sentences: readonly string[],
  speech: SpeechEndpoint,
  request: typeof fetch,
  client: AbortSignal,
  send: (chunk: Buffer, signal: AbortSignal) => void | Promise<void>,
  finishChunk?: (signal: AbortSignal) => void | Promise<void>,
  progress?: (event: PageSpeechProgress) => void,
  cache?: { read(index: number): Promise<Buffer | null>; write(index: number, data: Buffer): Promise<void> },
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
  const followupParallelism = sentences.length > OPENING_SENTENCES && (qwenOpeningPriority || speech.model === 'omnivoice')
    ? synthesisParallelism(url, speech.model, request, signal) : Promise.resolve(OPENING_SENTENCES);
  const segments = sentences.map((input, index) => ({
    input,
    index,
    firstAudio: index === 0 && qwenOpeningPriority,
    audio: new Readable({ read() {} }),
  }));
  let size = 0;

  function enqueue(segment: typeof segments[number], chunk: Buffer) {
    size += chunk.length;
    if (size > PAGE_SPEECH_MAX_AUDIO_BYTES) throw new Error('Page speech audio exceeded the limit');
    segment.audio.push(chunk);
  }

  // The page limit bounds all audio, including out-of-order bytes held for later segments.
  async function synthesize(segment: typeof segments[number]) {
    signal.throwIfAborted();
    if (cache) {
      const saved = await cache.read(segment.index);
      signal.throwIfAborted();
      if (saved) {
        enqueue(segment, saved);
        progress?.({ type: 'progress', index: segment.index, state: 'received' });
        segment.audio.push(null);
        return;
      }
    }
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
    const parts: Buffer[] = [];
    for await (const chunk of Readable.fromWeb(audio.body as Parameters<typeof Readable.fromWeb>[0], { signal })) {
      signal.throwIfAborted();
      if (!chunk.length) continue;
      received = true;
      if (cache) parts.push(chunk);
      enqueue(segment, chunk);
    }
    signal.throwIfAborted();
    if (!received) throw new Error('Empty synthesis response');
    if (cache) await cache.write(segment.index, Buffer.concat(parts));
    signal.throwIfAborted();
    progress?.({ type: 'progress', index: segment.index, state: 'received' });
    segment.audio.push(null);
  }

  const run = async (segment: typeof segments[number]) => {
    try {
      await synthesize(segment);
    } catch (error) {
      if (!signal.aborted) progress?.({ type: 'progress', index: segment.index, state: 'failed' });
      siblings.abort(error);
    }
  };
  const closeQueues = () => { for (const segment of segments) segment.audio.destroy(); };
  signal.addEventListener('abort', closeQueues, { once: true });
  const produce = (async () => {
    const opening = segments.slice(0, OPENING_SENTENCES);
    const first = opening.shift();
    if (!first) return;
    const firstTask = run(first);
    if (qwenOpeningPriority && opening.length) {
      const headStart = new AbortController();
      await Promise.race([firstTask, delay(OPENING_HEAD_START_MS, undefined, {
        signal: AbortSignal.any([signal, headStart.signal]),
      }).catch(() => undefined)]);
      headStart.abort();
    }
    await Promise.all([firstTask, ...opening.map(run)]);
    let next = OPENING_SENTENCES;
    if (signal.aborted || next >= segments.length) return;
    const limit = Math.min(await followupParallelism, segments.length - next);
    await Promise.all(Array.from({ length: limit }, async () => {
      while (!signal.aborted && next < segments.length) await run(segments[next++]);
    }));
  })().catch((error: unknown) => { siblings.abort(error); });

  try {
    for (const segment of segments) {
      for await (const chunk of segment.audio) {
        signal.throwIfAborted();
        await send(chunk, signal);
      }
      signal.throwIfAborted();
      await finishChunk?.(signal);
    }
    signal.throwIfAborted();
  } catch (error) {
    if (!signal.aborted) siblings.abort(error);
    throw signal.reason;
  } finally {
    await produce;
    signal.removeEventListener('abort', closeQueues);
  }
}
