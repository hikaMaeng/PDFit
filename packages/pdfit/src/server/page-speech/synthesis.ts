import { sendInference } from '../services/inferencePolicy.js';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { AI_MODEL_PRIORITY, AiModelQueue } from '../services/aiModelQueue.js';
import { PAGE_SPEECH_MAX_AUDIO_BYTES, PAGE_SPEECH_MEDIA_TYPE, PAGE_SPEECH_OPENING_SENTENCES as OPENING_SENTENCES, type PageSpeechProgress } from '../../common/protocol/ocr/speech.js';

export type SpeechEndpoint = {
  baseUrl: string;
  model: string;
  cacheKey?: string;
  requestQueue?: AiModelQueue;
  voice: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
};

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
  cache?: { read(index: number): Promise<Buffer | null>; write(index: number, data: Buffer): Promise<void> },
  opening?: { index: number; audio: Buffer | null; cached(index: number): boolean },
  summary = false,
) {
  const url = new URL(speech.baseUrl);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/audio/speech`;
  const headers = new Headers(speech.headers);
  headers.set('Content-Type', 'application/json');
  headers.set('Accept', PAGE_SPEECH_MEDIA_TYPE);
  const siblings = new AbortController();
  const signal = AbortSignal.any([client, siblings.signal]);
  signal.throwIfAborted();
  const qwenOpeningPriority = /^qwen3-tts-(?:1\.7|0\.6)b-base$/.test(speech.model);
  const queue = speech.requestQueue ?? new AiModelQueue(OPENING_SENTENCES);
  const start = opening?.index ?? 0;
  const segments = sentences.map((input, index) => ({
    input,
    index,
    bytes: 0,
    audio: index >= start ? new Readable({ read() {} }) : undefined,
  }));
  let size = 0;
  const firstMissing = opening?.audio ? sentences.findIndex((_, index) => index > start && !opening.cached(index)) : start;

  function enqueue(segment: typeof segments[number], chunk: Buffer) {
    size += chunk.length;
    segment.bytes += chunk.length;
    if ((summary ? segment.bytes : size) > PAGE_SPEECH_MAX_AUDIO_BYTES) throw new Error('Page speech audio exceeded the limit');
    segment.audio?.push(chunk);
  }

  // Long summaries use a per-sentence ceiling and bounded lookahead.
  async function synthesize(segment: typeof segments[number]) {
    signal.throwIfAborted();
    // Admit known misses in reading order without racing independent disk lookups.
    if (cache && (!opening || segment.index <= start || opening.cached(segment.index))) {
      const saved = opening?.index === segment.index ? opening.audio : await cache.read(segment.index);
      signal.throwIfAborted();
      if (saved) {
        if (segment.audio) enqueue(segment, saved);
        progress?.({ type: 'progress', index: segment.index, state: 'received' });
        segment.audio?.push(null);
        return;
      }
    }
    const firstAudio = qwenOpeningPriority && segment.index === firstMissing;
    const priority = segment.audio ? AI_MODEL_PRIORITY.interactive : AI_MODEL_PRIORITY.background;
    await queue.run({ signal, timeoutMs: speech.timeoutMs, priority }, async (admittedSignal) => {
      const response = sendInference(request, url.toString(), { kind: 'speech' }, {
        method: 'POST', headers, signal: admittedSignal,
        body: {
          model: speech.model,
          voice: speech.voice,
          input: segment.input,
          response_format: 'mp3',
          ...(firstAudio ? { priority: 'first_audio' } : {}),
        },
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
      for await (const chunk of Readable.fromWeb(audio.body as Parameters<typeof Readable.fromWeb>[0], { signal: admittedSignal })) {
        admittedSignal.throwIfAborted();
        if (!chunk.length) continue;
        received = true;
        if (cache) parts.push(chunk);
        enqueue(segment, chunk);
      }
      admittedSignal.throwIfAborted();
      if (!received) throw new Error('Empty synthesis response');
      if (cache) await cache.write(segment.index, Buffer.concat(parts));
      admittedSignal.throwIfAborted();
      progress?.({ type: 'progress', index: segment.index, state: 'received' });
      segment.audio?.push(null);
    });
  }

  const run = async (segment: typeof segments[number]) => {
    try {
      await synthesize(segment);
    } catch (error) {
      if (!signal.aborted) progress?.({ type: 'progress', index: segment.index, state: 'failed' });
      if (segment.audio) siblings.abort(error);
    }
  };
  let drained = start;
  const waiting = new Set<() => void>();
  const resume = () => { for (const wake of waiting) wake(); waiting.clear(); };
  const closeQueues = () => { resume(); for (const segment of segments) segment.audio?.destroy(); };
  signal.addEventListener('abort', closeQueues, { once: true });
  const produce = (async () => {
    if (!segments.length) return;
    let next = start + 1;
    const limit = Math.min(queue.limit, segments.length - start);
    const fill = async () => {
      while (!signal.aborted && next < segments.length) {
        if (summary && next >= drained + Math.max(limit, OPENING_SENTENCES)) {
          await new Promise<void>(resolve => waiting.add(resolve));
          continue;
        }
        await run(segments[next++]);
      }
    };
    const first = run(segments[start]);
    if (qwenOpeningPriority && limit > 1) {
      const headStart = new AbortController();
      await Promise.race([first, delay(OPENING_HEAD_START_MS, undefined, {
        signal: AbortSignal.any([signal, headStart.signal]),
      }).catch(() => undefined)]);
      headStart.abort();
    }
    await Promise.all([first.then(fill), ...Array.from({ length: limit - 1 }, fill)]);
    // Earlier lines only populate the cache. Never append them to the playback stream.
    for (let index = 0; cache && index < start && !signal.aborted; index++) {
      if (!opening?.cached(index)) await run(segments[index]);
    }
  })().catch((error: unknown) => { siblings.abort(error); });

  try {
    for (const segment of segments) {
      if (!segment.audio) continue;
      for await (const chunk of segment.audio) {
        signal.throwIfAborted();
        await send(chunk, signal);
      }
      signal.throwIfAborted();
      await finishChunk?.(signal);
      drained++;
      resume();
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
