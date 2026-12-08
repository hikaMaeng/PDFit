import { prepareComicArt } from '@comicai/core/art';
import { generateComicStoryboard as runStoryboard } from '@comicai/core/storyboard';
import type { DrawInput } from '@comicai/core/worker';
import type { ComicSection, EducationSettings, ComicSourcePage } from '@comicai/core/story';
export { comicCast } from '@comicai/core/storyboard';
import { setTimeout as sleep } from 'node:timers/promises';
import sharp from 'sharp';
import { type ComicPanel, type ComicStoryboard } from '../../common/protocol/study-comic/index.js';
import type { BookBotModelConfig } from '../book-bot/types.js';
import { AI_MODEL_PRIORITY, AI_MODEL_REQUEST_TIMEOUT_MS, AiModelRequestError, chatCompletionsUrl, streamAiCompletion } from '../services/aiModelRequest.js';
import type { ComicReference } from './references.js';
import { COMIC_ART_STYLE } from './personas.js';
import { comicPoses } from './posePrompt.js';
import { ComicFailure } from './source.js';

export type ComicImageModel = {
  model: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  apibond?: boolean;
  editModel?: string;
} & ({ baseUrl: string; draw?: never } | { baseUrl?: never; draw(input: DrawInput, signal: AbortSignal): Promise<Buffer> });

export async function requestComicJson<T>(request: typeof fetch, endpoint: BookBotModelConfig, instruction: string,
  input: object, validate: (json: unknown) => T): Promise<T> {
  async function complete(prompt: string, jsonGrammar = false): Promise<T> {
    let json: unknown;
    try {
      const content = await streamAiCompletion(chatCompletionsUrl(endpoint.baseUrl), {
        model: endpoint.model,
        messages: [{ role: 'system', content: prompt }, { role: 'user', content: JSON.stringify(input) }],
        // These aliases can use the entire completion budget for reasoning before emitting any JSON.
        ...(/^qwen(?:4|36)-35b$/i.test(endpoint.model) ? { reasoning_effort: 'none' } : {}),
        ...(jsonGrammar ? { response_format: { type: 'json_schema', json_schema: {
          name: 'comic_object', schema: { type: 'object', additionalProperties: true },
        } } } : {}),
      }, { headers: endpoint.headers, timeoutMs: endpoint.timeoutMs, concurrency: endpoint.ocrConcurrency,
        priority: AI_MODEL_PRIORITY.interactive, request });
      // Some editors append their notes after a correctly fenced JSON object.
      const trimmed = content.trim();
      const fenced = /^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}(?:\s|$)/i.exec(trimmed);
      json = JSON.parse(fenced ? fenced[1]! : trimmed);
    } catch (cause) {
      throw new ComicFailure('script', cause);
    }
    return validate(json);
  }

  try {
    return await complete(instruction);
  } catch (error) {
    if (!(error instanceof ComicFailure) || error.code !== 'script' ||
      (error.cause !== undefined && !(error.cause instanceof SyntaxError))) throw error;
    const repair = `${instruction}\nThe previous response failed validation. Produce a new JSON object from the same source. Before returning it, check every required key, array size, physical PDF page number and identifier against the instructions.`;
    if (error.cause instanceof SyntaxError && /^qwen4-35b$/i.test(endpoint.model)) {
      try { return await complete(repair, true); } catch (grammarError) {
        if (!(grammarError instanceof ComicFailure && grammarError.cause instanceof AiModelRequestError &&
            [400, 422].includes(grammarError.cause.httpStatus ?? 0))) throw grammarError;
      }
    }
    return complete(repair);
  }
}

export function comicJsonModel(request: typeof fetch, model: BookBotModelConfig) {
  return {
    config: model,
    complete: <T>(config: BookBotModelConfig, instruction: string, input: object, validate: (json: unknown) => T) =>
      requestComicJson(request, config, instruction, input, validate),
  };
}

export async function generateComicStoryboard(request: typeof fetch, model: BookBotModelConfig, section: ComicSection,
  pages: ComicSourcePage[], language: string, settings: EducationSettings, stages: Record<string, unknown> = {}) {
  return runStoryboard(comicJsonModel(request, model), section, pages, language, settings, await comicPoses(), stages);
}

async function normalizeComicImage(data: Buffer): Promise<Buffer> {
  const image = sharp(data, { limitInputPixels: 4_194_304, failOn: 'error', animated: false });
  const { format } = await image.metadata();
  if (format !== 'png' && format !== 'webp' && format !== 'jpeg') throw new ComicFailure('image');
  return image.resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
}

const MAX_IMAGE_JSON = 16 * 1024 * 1024;

async function readImageJson(response: Response): Promise<unknown> {
  if (!response.body) throw new ComicFailure('image');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_IMAGE_JSON) throw new ComicFailure('image');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function generateComicImage(request: typeof fetch, endpoint: ComicImageModel, panel: ComicPanel,
  storyboard: ComicStoryboard, seedKey: string, cancellation?: AbortSignal,
  references: ComicReference[] = [], descriptions: string[] = [], correction?: string): Promise<Buffer> {
  const edit = Boolean(endpoint.editModel && references.length);
  const timeout = AbortSignal.timeout(endpoint.timeoutMs ?? AI_MODEL_REQUEST_TIMEOUT_MS);
  const signal = cancellation ? AbortSignal.any([timeout, cancellation]) : timeout;
  const drawInput = prepareComicArt(panel, storyboard, seedKey, edit, Boolean(endpoint.apibond),
    references, descriptions, panel.pose ? await comicPoses() : [], COMIC_ART_STYLE, correction);
  const { prompt, seed, width, height } = drawInput;
  const size = width + 'x' + height;
  if (endpoint.draw) {
    try {
      return await normalizeComicImage(await endpoint.draw(drawInput, signal));
    } catch (error) {
      throw new ComicFailure('image', error);
    }
  }
  const url = new URL(endpoint.baseUrl);
  url.pathname = url.pathname.replace(/\/$/, '') + '/images/' + (edit ? 'edits' : 'generations');
  const headers = new Headers(endpoint.headers);
  headers.set('Accept', 'application/json');
  headers.set('Content-Type', 'application/json');
  if (endpoint.apibond) headers.delete('X-Apibond-Model');
  let body: BodyInit;
  if (edit) {
    const form = new FormData();
    form.set('model', endpoint.editModel!);
    form.set('prompt', prompt);
    form.set('size', size);
    for (const [i, ref] of references.entries()) {
      form.append(references.length === 1 ? 'image' : 'image[]', new Blob([new Uint8Array(ref.png)], { type: 'image/png' }), `character-${i + 1}.png`);
    }
    const encoded = new Response(form);
    headers.set('Content-Type', encoded.headers.get('Content-Type')!);
    body = await encoded.arrayBuffer();
  } else {
    body = JSON.stringify({
      model: endpoint.model, size, n: 1, response_format: 'b64_json', prompt,
      ...(endpoint.apibond ? { steps: 24, guidance: 4.5, seed, output_format: 'png',
        negative_prompt: 'comic strip, split screen, collage, panel borders, gutters, speech balloons, captions, typography, glyphs, handwriting, numbers, words, lettering, logos, watermark, extra people, swapped costumes, duplicate faces' } : {}),
    });
  }
  try {
    for (let attempt = 0; ; attempt += 1) {
      const response = await request(url.toString(), { method: 'POST', headers, body, signal, redirect: 'error' });
      if (!response.ok) {
        // Retry only explicit pre-generation capacity/loading responses.
        const status = response.status;
        const detail = status === 409 || status === 503
          ? JSON.stringify(await readImageJson(response).catch(() => null)) : '';
        if (!response.bodyUsed) await response.body?.cancel().catch(() => undefined);
        if (!/model_loading|model_busy|no eligible backend has free capacity/i.test(detail)) throw new ComicFailure('image');
        const retryAfter = response.headers.get('Retry-After');
        const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : NaN;
        const delay = Number.isFinite(seconds) ? seconds * 1000 : retryAfter ? Date.parse(retryAfter) - Date.now() : NaN;
        // A busy shared GPU may spend minutes on another image. The configured request deadline and cancellation govern the wait.
        const backoff = Number.isFinite(delay) ? Math.max(1000, Math.min(delay, 2_147_000_000)) : Math.min(10_000, 1500 * (attempt + 1));
        await sleep(backoff, undefined, { signal });
        continue;
      }
      const result = await readImageJson(response) as { data?: Array<{ b64_json?: unknown }> } | null;
      const data = result?.data?.[0]?.b64_json;
      if (typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new ComicFailure('image');
      return await normalizeComicImage(Buffer.from(data, 'base64'));
    }
  } catch {
    throw new ComicFailure('image');
  }
}
