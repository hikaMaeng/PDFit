import { PDF_CHUNK_SIZE, PDF_CHUNK_STREAM, type ChunkProgress, type PdfChunkManifest } from '../../../common/protocol/pdfChunks.js';
import { accountScopedResourceUrl } from '../../model/browserAccount.js';
import { openPdfWithRetry } from '../pdfOpenRetry.js';

// Keyed by the response object so an old tab cannot change another book's connection budget.
const limits = new WeakMap<PdfChunkManifest, number>();
export const rippleLimit = (manifest: PdfChunkManifest) => limits.get(manifest) ?? 6;

function resource(url: string, revision: string, part: string, query: Record<string, string>) {
  const path = url.split('?')[0];
  const params = new URLSearchParams({ pageEditRevision: revision, ...query });
  return accountScopedResourceUrl(`${path}/chunks/${part}?${params}`);
}

export function chunkError(status: number, code: string, retryAfterMs?: number) {
  return Object.assign(new Error(`PDF chunk request failed (${status}): ${code}`), { status, code, retryAfterMs });
}

async function request<T>(url: string, signal: AbortSignal, priority: RequestPriority,
  read: (response: Response) => Promise<T>, timeoutMs = 60_000): Promise<T> {
  return openPdfWithRetry(async () => {
    try {
      const response = await fetch(url, { cache: 'no-store', priority,
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
      if (response.status !== 200) {
        const delay = Number(response.headers.get('Retry-After'));
        const reason = await response.json().catch(() => null);
        const code = typeof reason?.code === 'string' ? reason.code :
          reason?.error === 'ACCOUNT_MISMATCH' ? 'ACCOUNT_MISMATCH' : 'unavailable';
        throw chunkError(response.status, code, delay > 0 ? delay * 1000 : undefined);
      }
      const result = await read(response);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError')) {
        throw chunkError(0, 'network');
      }
      throw error;
    }
  }, signal);
}

async function readManifest(response: Response, progress: (value: ChunkProgress) => void): Promise<PdfChunkManifest> {
  if (!response.headers.get('Content-Type')?.startsWith(PDF_CHUNK_STREAM)) return response.json();
  if (!response.body) throw chunkError(422, 'empty');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw chunkError(422, 'incomplete');
      const lines = (pending + value).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.code) throw chunkError(event.status, event.code);
        if (event.revision) return event;
        if (!['queued', 'inspecting', 'splitting', 'publishing'].includes(event.stage)) throw chunkError(422, 'progress');
        progress(event);
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export async function fetchChunkManifest(url: string, signal: AbortSignal,
  progress: (value: ChunkProgress) => void): Promise<PdfChunkManifest> {
  const revision = new URLSearchParams(url.split('?')[1]).get('pageEditRevision');
  if (!revision) throw chunkError(409, 'revision');
  const target = resource(url, revision, 'manifest', {});
  return request(target, signal, 'high', async response => {
    const m = await readManifest(response, value => {
      signal.throwIfAborted();
      progress(value);
    });
    if (m?.revision !== revision) throw chunkError(409, 'conflict');
    if (m.chunkSize !== PDF_CHUNK_SIZE || typeof m.generation !== 'string' || !/^[a-f\d]{64}$/i.test(m.generation) ||
      !Number.isSafeInteger(m.pageCount) || m.pageCount < 1 || !Array.isArray(m.pages) || m.pages.length !== m.pageCount ||
      !Array.isArray(m.chunks) || !m.chunks.length ||
      m.chunks.some((c, index) => c?.id !== index + 1 || c.start !== (index ? m.chunks[index - 1].end + 1 : 1) ||
        !Number.isSafeInteger(c.end) || c.end < c.start || c.end > m.pageCount) ||
      m.chunks[m.chunks.length - 1].end !== m.pageCount ||
      m.pages.some((p, index) => p?.index !== index || !Number.isFinite(p.widthPts) || p.widthPts <= 0 ||
        !Number.isFinite(p.heightPts) || p.heightPts <= 0 || ![0, 90, 180, 270].includes(p.rotation))) {
      throw chunkError(422, 'manifest');
    }
    // HTTP/1.1 shares its connection budget with the SSE channel and urgent navigation.
    if (response.url && typeof performance?.getEntriesByName === 'function') {
      const timings = performance.getEntriesByName(response.url, 'resource') as PerformanceResourceTiming[];
      if (timings[timings.length - 1]?.nextHopProtocol === 'http/1.1') limits.set(m, 4);
    }
    return m;
  }, 900_000);
}

export function fetchChunk(url: string, manifest: PdfChunkManifest, id: number,
  signal: AbortSignal, urgent: boolean): Promise<Blob> {
  const target = resource(url, manifest.revision, String(id), { generation: manifest.generation });
  return request(target, signal, urgent ? 'high' : 'low', async response => {
    if (response.headers.get('X-Pdfit-Chunk-Generation') !== manifest.generation ||
        response.headers.get('X-Pdfit-Chunk-Id') !== String(id)) {
      await response.body?.cancel().catch(() => undefined);
      throw chunkError(409, 'conflict');
    }
    const length = Number(response.headers.get('Content-Length'));
    const blob = await response.blob();
    if (blob.type.split(';')[0] !== 'application/pdf' || !blob.size || (length && blob.size !== length) ||
        await blob.slice(0, 5).text() !== '%PDF-') throw chunkError(422, 'corrupt');
    return blob;
  });
}
