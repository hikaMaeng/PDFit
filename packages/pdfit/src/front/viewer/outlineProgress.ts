import type { PdfOutlineResult } from './pdfOutline.js';

export type OutlineStage = 'storage' | 'openPdf' | 'embedded' | 'isbn' | 'catalog' | 'parse' | 'match' | 'save';

export type OutlineStageUpdate = {
  stage: OutlineStage;
  status: 'running' | 'done' | 'empty' | 'partial' | 'failed';
  pages?: { checked: number; total: number };
};

export type OutlinePreview = Extract<PdfOutlineResult, { status: 'ok' }>;

export interface OutlineReadObserver {
  stage(update: OutlineStageUpdate): void;
  preview(result: OutlinePreview): void;
}
