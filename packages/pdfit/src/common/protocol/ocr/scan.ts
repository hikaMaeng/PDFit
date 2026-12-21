import type { AiModelProgress } from '../ai-model/index.js';

export interface OcrScanPages {
  pages: number[];
  blankPages: number[];
  speechPages?: SpeechPageProgress[];
}

export interface SpeechPageProgress {
  pageIndex: number;
  ready: number;
  total: number;
}

export interface OcrScanJob {
  id: string;
  status: 'running' | 'cancelling' | 'stopping' | 'completed' | 'cancelled' | 'failed';
  startPage: number;
  endPage?: number;
  pageCount: number | null;
  activePages: number[];
  scanQueue?: { nextPage: number | null; retryPages: number[] };
  modelPages?: Partial<Record<number, AiModelProgress>>;
  processedPages: number;
  failure?: 'unavailable' | 'source-changed' | 'error';
  failedPage?: number;
}

export function isOcrScanActive(job: OcrScanJob | null): boolean {
  return job?.status === 'running' || job?.status === 'cancelling' || job?.status === 'stopping';
}
