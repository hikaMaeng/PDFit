import {
  COMIC_LLM_STAGES, COMIC_PRODUCTION_STAGES, type StudyBatch, type StudyBatchSection,
} from '../../../common/protocol/study-comic/index.js';
import { RSC } from './resource.js';

export type RetrySectionCommand = {
  action: 'retrySection'; id: string; bookIndex: number; key: string; jobId: string; finishedAt: number; refreshSource?: true;
};

const activeStages = new Set<string>([...COMIC_LLM_STAGES, ...COMIC_PRODUCTION_STAGES, 'lettering', 'script', 'images']);
const productionStages = new Set<string>(COMIC_PRODUCTION_STAGES);
const sectionLabels: Record<StudyBatchSection['state'], RSC> = {
  pending: RSC.LIBRARY_STUDY_BATCH_PENDING_STATUS,
  waiting: RSC.LIBRARY_STUDY_BATCH_WAITING_STATUS,
  done: RSC.LIBRARY_STUDY_BATCH_DONE_STATUS,
  failed: RSC.LIBRARY_STUDY_BATCH_FAILED_STATUS,
};

export function sectionStatusKey(status: StudyBatch['status'], section: StudyBatchSection): RSC {
  if ((section.retry || section.refreshSource) && (section.state === 'pending' || section.state === 'waiting')) {
    return RSC.LIBRARY_STUDY_BATCH_RETRY_SCHEDULED_STATUS;
  }
  if (status === 'running' && section.state === 'waiting' && section.jobId && activeStages.has(section.detail ?? '')) {
    return RSC.LIBRARY_STUDY_BATCH_IN_PROGRESS_STATUS;
  }
  return sectionLabels[section.state];
}

// Pausing stops the batch poller. A linked job may have finished since the last check.
export function pausedComicSections(batch: StudyBatch) {
  if (batch.status !== 'paused') return [];
  return batch.books.flatMap(book => book.stage !== 'comic' ? [] : (book.sections ?? [])
    .filter(section => section.state === 'waiting' && section.jobId && !section.retry && !section.refreshSource)
    .map(section => ({ book, section })));
}

// Manual editing opens the stage list only for production jobs. Legacy jobs
// can be linked too, but their manual editor does not offer the queue button.
export function hasProductionStage(section: StudyBatchSection) {
  return productionStages.has(section.detail ?? '');
}

export function sectionRetryCommand(batch: Pick<StudyBatch, 'id' | 'status'>, bookIndex: number,
  section: StudyBatchSection, mode?: 'refreshSource'): RetrySectionCommand | undefined {
  const { key, jobId, finishedAt, detail, state } = section;
  if (batch.status !== 'running' || state !== 'failed' || !jobId || !finishedAt) return undefined;
  const refreshSource = mode === 'refreshSource';
  const eligible = refreshSource
    ? detail === 'scenario:script' && Number.isSafeInteger(finishedAt) && finishedAt > 0
    : detail?.match(/:(timeout|transport|modelLoading|reviewRejected|script:lessonRejected)$/);
  if (!eligible) return undefined;
  return { action: 'retrySection', id: batch.id, bookIndex, key, jobId, finishedAt, ...(refreshSource && { refreshSource }) };
}
