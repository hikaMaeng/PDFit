import { STUDY_ID, type ComicLlmStage, type ComicPanelEdit, type ComicProductionStage, type ComicTailEdit } from '../../common/protocol/study-comic/index.js';
import type { ComicBalloonEdit } from '../../common/protocol/study-comic/balloonEdit.js';
import { ComicFailure } from './source.js';
import type { ComicAiTextSelection } from '../../common/protocol/study-comic/education.js';

export type ComicAiStage = ComicLlmStage | ComicProductionStage | 'lettering';
export type ComicAiRetry = { from?: ComicAiStage; panel?: number; panelEdit?: ComicPanelEdit; tailEdit?: ComicTailEdit;
  balloonEdit?: ComicBalloonEdit; marginPanel?: number; previous?: Partial<Record<ComicAiStage, unknown>>; pdfitText?: ComicAiTextSelection; pdfitImage?: true; pdfitImageSelection?: ComicAiTextSelection };
export type ComicAiJob = {
  id: string;
  kind?: string;
  setName?: string | null;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  stage: ComicAiStage | 'episode_ideas' | null;
  artifacts: Partial<Record<ComicAiStage | 'episode_ideas', unknown>>;
  balloonDraft?: unknown;
  error: { code: string; message?: unknown } | null;
  episodeProgress?: unknown;
};

const maxJson = 16 * 1024 * 1024;
const maxPng = 8 * 1024 * 1024;
// A 1760×2480 page contains about 13 MiB of uncompressed RGB pixels.
const maxPagePng = 16 * 1024 * 1024;
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

export class ComicAiHttpFailure extends ComicFailure {
  constructor(readonly status: number) {
    super(status === 409 ? 'busy' : status === 422 ? 'script' : 'comicaiConnection');
  }
}

async function readBody(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) throw new ComicFailure('comicaiConnection');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, bytes);
      bytes += value.length;
      if (bytes > limit) throw new ComicFailure('comicaiConnection');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function comicAiClient(url: string, token: string | undefined, request: typeof fetch = fetch) {
  async function send(path: string, body?: object, contentType = 'application/json', idempotencyKey?: string) {
    try {
      const encoded = body && JSON.stringify(body);
      if (encoded && Buffer.byteLength(encoded) > 32 * 1024 * 1024) throw new ComicFailure('length');
      const response = await request(url + '/v1/' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          Accept: contentType,
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: encoded,
        signal: AbortSignal.timeout(20_000), redirect: 'error',
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new ComicAiHttpFailure(response.status);
      }
      return response;
    } catch (error) {
      if (error instanceof ComicFailure) throw error;
      throw new ComicFailure('comicaiConnection', error);
    }
  }

  async function readJson(path: string, body?: object, idempotencyKey?: string): Promise<unknown> {
    try {
      return JSON.parse((await readBody(await send(path, body, 'application/json', idempotencyKey), maxJson)).toString('utf8'));
    } catch (error) {
      if (error instanceof ComicFailure) throw error;
      throw new ComicFailure('comicaiConnection', error);
    }
  }

  async function submit(path: string, body: object, key?: string): Promise<string> {
    const result = await readJson(path, body, key) as { id?: unknown } | null;
    if (typeof result?.id !== 'string' || !STUDY_ID.test(result.id)) throw new ComicFailure('comicaiConnection');
    return result.id;
  }

  const readJob = async (id: string, path = '', body?: object): Promise<ComicAiJob> => {
    const result = await readJson('jobs/' + id + path, body) as Partial<ComicAiJob> | null;
    if (result?.id !== id || !['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(result.status ?? '') ||
      !result.artifacts || typeof result.artifacts !== 'object' || Array.isArray(result.artifacts)) throw new ComicFailure('comicaiConnection');
    return result as ComicAiJob;
  };

  async function png(path: string, limit = maxPng): Promise<Buffer> {
    try {
      const image = await readBody(await send(path, undefined, 'image/png'), limit);
      if (!image.subarray(0, pngSignature.length).equals(pngSignature)) throw new ComicFailure('image');
      return image;
    } catch (error) {
      if (error instanceof ComicFailure) throw error;
      throw new ComicFailure('comicaiConnection', error);
    }
  }
  return {
    start: (body: object, key: string) => submit('jobs', body, key),
    generateEpisodes: (body: object, key: string) => submit('episodes/generate', body, key),
    retry: (id: string, body: ComicAiRetry, key: string) => submit('jobs/' + id + '/retry', body, key),
    cancel: (id: string) => readJob(id, '/cancel', {}),
    job: (id: string) => readJob(id),
    png: (id: string, panel: number, variant?: 'art') => png('jobs/' + id + '/images/' + panel + (variant === 'art' ? '?variant=art' : '')),
    page: (id: string, page: number) => png('jobs/' + id + '/pages/' + page, maxPagePng),
    layout: (id: string) => png('layouts/' + id + '/preview'),
  };
}
