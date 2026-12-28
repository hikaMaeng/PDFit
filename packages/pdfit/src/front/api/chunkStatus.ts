import { PDF_CHUNK_STATUS_ROUTE, type PdfChunkState } from '../../common/protocol/pdfChunks.js';

export type ChunkBook = { folder: string; filename: string };

async function post(path: string, body: unknown) {
  const response = await fetch('/api/folders' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error('PDF chunk request failed (' + response.status + ')');
  return response.json();
}

function parseState(value: unknown): PdfChunkState {
  switch (value) {
    case 'missing': case 'pending': case 'ready': case 'failed': case 'unsupported': return value;
    default: throw new Error('Invalid PDF chunk state');
  }
}

export const chunkStatusApi = {
  async read(books: ChunkBook[]): Promise<PdfChunkState[]> {
    const { states } = await post(PDF_CHUNK_STATUS_ROUTE, { books });
    if (!Array.isArray(states) || states.length !== books.length) throw new Error('Incomplete PDF chunk status');
    return states.map(parseState);
  },
  async start({ folder, filename }: ChunkBook): Promise<PdfChunkState> {
    const file = '/' + encodeURIComponent(folder) + '/files/' + encodeURIComponent(filename);
    const { state } = await post(file + '/chunks', {});
    return parseState(state);
  },
};
