import type { StudyBatch, StudyBatchBook } from '../../../common/protocol/study-comic/index.js';

export type RetryPreparationCommand = {
  action: 'retryPreparation'; id: string; bookIndex: number;
  failedStage: 'ocr' | 'outline'; startedAt: number; detail: string;
};

export function preparationRetryScheduled(book: StudyBatchBook): boolean {
  return (book.stage === 'ocr' || book.stage === 'outline') && book.detail === 'retry-preparation';
}

export function preparationRetryCommand(batch: Pick<StudyBatch, 'id' | 'status'>, bookIndex: number,
  book: StudyBatchBook): RetryPreparationCommand | undefined {
  const { stage, failedStage, sections, startedAt, detail } = book;
  if (batch.status !== 'running' || stage !== 'failed' || (failedStage !== 'ocr' && failedStage !== 'outline') ||
    sections?.length || typeof startedAt !== 'number' || !Number.isSafeInteger(startedAt) || startedAt <= 0 ||
    !detail?.trim() || /cancel|deleted|changed/i.test(detail)) return undefined;
  return { action: 'retryPreparation', id: batch.id, bookIndex, failedStage, startedAt, detail };
}
