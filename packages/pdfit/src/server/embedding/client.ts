import { sendInference } from '../services/inferencePolicy.js';
import { AI_MODEL_PRIORITY, AiModelQueue } from '../services/aiModelQueue.js';
import type { EmbeddingModel } from '../../common/protocol/embedding-search/index.js';
import type { AiModelProgress } from '../../common/protocol/ai-model/index.js';

export interface EmbeddingEndpoint {
  model: EmbeddingModel;
  baseUrl: string;
  headers: Record<string, string>;
  requestQueue?: AiModelQueue;
  timeoutMs?: number;
}

export class EmbeddingUpstreamError extends Error {
  constructor(readonly status: number, readonly retryAt?: number) { super(`Embedding provider error (${status})`); }
}

export const EMBEDDING_REQUEST_BYTES = 48 * 1024;
const RESPONSE_BYTES = 8 * 1024 * 1024;

export function embeddingBatchWidth(model: EmbeddingModel): number {
  return Math.min(model.embeddingConcurrency, Math.max(1, Math.floor(32_768 / model.dimensions)), 32);
}

function parseVectors(data: unknown, count: number, dimensions: number, indexDimensions: number): number[][] {
  const rows = (data as { data?: unknown })?.data;
  if (!Array.isArray(rows) || rows.length !== count) throw new EmbeddingUpstreamError(502);
  const output = new Array<number[]>(count);
  for (const row of rows) {
    const index = row?.index;
    const vector: unknown = row?.embedding;
    if (!Number.isInteger(index) || index < 0 || index >= count || output[index] || !Array.isArray(vector)
      || vector.length !== dimensions || vector.some((value) => typeof value !== 'number' || !Number.isFinite(Math.fround(value)))
      || !vector.slice(0, indexDimensions).some((value) => Math.fround(value) !== 0)) throw new EmbeddingUpstreamError(502);
    output[index] = vector;
  }
  return output;
}

export class EmbeddingClient {
  private readonly defaultQueue = new AiModelQueue();

  constructor(private readonly request: typeof fetch = fetch) {}

  embed(endpoint: EmbeddingEndpoint, input: string[], background = false, signal?: AbortSignal,
    onProgress?: (phase: AiModelProgress) => void): Promise<number[][]> {
    const body = { model: endpoint.model.name, input: [...input] };
    if (!input.length || input.length > embeddingBatchWidth(endpoint.model) || Buffer.byteLength(JSON.stringify(body)) > EMBEDDING_REQUEST_BYTES) {
      return Promise.reject(new EmbeddingUpstreamError(400));
    }
    const queue = endpoint.requestQueue ?? this.defaultQueue;
    if (queue.waiting >= 32) return Promise.reject(new EmbeddingUpstreamError(429));
    return queue.run({
      signal, onProgress, timeoutMs: endpoint.timeoutMs ?? (background ? 30_000 : 20_000),
      priority: background ? AI_MODEL_PRIORITY.background : AI_MODEL_PRIORITY.foreground,
    }, (activeSignal) => this.send(endpoint, input.length, body, activeSignal));
  }

  private async send(endpoint: EmbeddingEndpoint, count: number, body: object, signal: AbortSignal): Promise<number[][]> {
    signal.throwIfAborted();
    const url = new URL(endpoint.baseUrl);
    if (!['http:', 'https:'].includes(url.protocol)) throw new EmbeddingUpstreamError(400);
    const pathname = url.pathname.replace(/\/+$/, '');
    url.pathname = pathname.endsWith('/embeddings') ? pathname : `${pathname || '/v1'}/embeddings`;
    const headers = new Headers(endpoint.headers);
    headers.set('Content-Type', 'application/json');
    const response = await sendInference(this.request, url, { kind: 'embedding' }, { method: 'POST', headers, body, signal });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      const after = response.headers.get('retry-after');
      const retryAt = after ? (/^\d+$/.test(after) ? Date.now() + 1000 * Number(after) : Date.parse(after)) : undefined;
      throw new EmbeddingUpstreamError(response.status, retryAt);
    }
    const buffers: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const bytes of response.body) {
        size += bytes.byteLength;
        if (size > RESPONSE_BYTES) throw new EmbeddingUpstreamError(502);
        buffers.push(bytes);
      }
      return parseVectors(JSON.parse(Buffer.concat(buffers, size).toString('utf8')), count, endpoint.model.dimensions, endpoint.model.indexDimensions);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof EmbeddingUpstreamError) throw error;
      throw new EmbeddingUpstreamError(502);
    }
  }
}
