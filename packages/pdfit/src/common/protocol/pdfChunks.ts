/** Chunk IDs and user-facing pages start at one. PDFGPU page indexes start at zero. */
export const PDF_CHUNK_SIZE = 20;
export const PDF_CHUNK_STREAM = 'application/x-ndjson';

export type ChunkProgress =
  | { stage: 'queued' | 'inspecting' }
  | { stage: 'splitting' | 'publishing'; completed: number; total: number; pages: number; start: number; end: number };

export type PdfChunkState = 'missing' | 'pending' | 'ready' | 'failed' | 'unsupported';

/** Inclusive page ranges. Editing a book can change both boundaries. */
export interface PdfChunkRange {
  id: number;
  start: number;
  end: number;
}

export function findPdfChunk(chunks: readonly PdfChunkRange[], page: number): PdfChunkRange {
  if (!Number.isSafeInteger(page) || page < 1) throw new RangeError('Invalid PDF page');
  let low = 0, high = chunks.length - 1;
  while (low <= high) {
    const mid = low + Math.floor((high - low) / 2);
    const chunk = chunks[mid];
    if (page < chunk.start) high = mid - 1;
    else if (page > chunk.end) low = mid + 1;
    else return chunk;
  }
  throw new RangeError('Page outside PDF chunk ranges');
}

export interface PdfChunkManifest {
  revision: string;
  generation: string;
  pageCount: number;
  chunkSize: typeof PDF_CHUNK_SIZE;
  chunks: PdfChunkRange[];
  pages: { index: number; widthPts: number; heightPts: number; rotation: number }[];
}
