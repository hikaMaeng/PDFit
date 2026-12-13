import type { ComicAiSet } from './education.js';

export interface StudyBatchSection {
  key: string;
  title: string;
  state: 'pending' | 'waiting' | 'done' | 'failed';
  jobId?: string;
  detail?: string;
  attempts?: number;
  startedAt?: number;
  finishedAt?: number;
  retry?: boolean;
  checkAfter?: number;
  connectionFailures?: number;
}

export interface StudyBatchBook {
  folder: string;
  filename: string;
  stage: 'ocr' | 'outline' | 'comic' | 'done' | 'failed';
  failedStage?: 'ocr' | 'outline';
  detail?: string;
  done?: number;
  total?: number;
  sections?: StudyBatchSection[];
  startedAt?: number;
  scannedAt?: number;
  outlinedAt?: number;
  checked?: boolean;
  checkAfter?: number;
  attempts?: number;
}

export interface StudyBatch {
  id: string;
  tag: string;
  language: string;
  setId: string;
  status: 'running' | 'paused' | 'attention' | 'done';
  pauseReason?: 'storage';
  updatedAt: number;
  books: StudyBatchBook[];
}

export type StudyBatchResponse = { sets: ComicAiSet[]; batch: StudyBatch | null };
