import type { ChunkProgress } from '../../../common/protocol/pdfChunks.js';
import { chunkError } from './http.js';
import type { splitExternal } from './splitExternal.js';

export async function prepareExternal(url: string, signal: AbortSignal, progress: (value: ChunkProgress) => void) {
  progress({ stage: 'inspecting' });
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(900_000)]) });
  if (!response.ok) throw chunkError(response.status, 'external');
  const blob = await response.blob();
  signal.throwIfAborted();
  const worker = new Worker(new URL('./external.worker.js', import.meta.url), { type: 'module' });
  try {
    return await new Promise<ReturnType<typeof splitExternal>>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.onerror = () => reject(chunkError(422, 'external'));
      worker.onmessage = ({ data }) => {
        if (data.error) reject(chunkError(422, 'unsupported'));
        else if (data.stage) progress(data);
        else resolve(data);
      };
      worker.postMessage(blob);
    });
  } finally { worker.terminate(); }
}
