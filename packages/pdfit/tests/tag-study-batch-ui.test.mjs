import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RSC } from '../dist/front/components/study-batch/resource.js';
import { preparationRetryCommand, preparationRetryScheduled } from '../dist/front/components/study-batch/preparationStatus.js';
import { hasProductionStage, pausedComicSections, sectionRetryCommand, sectionStatusKey } from '../dist/front/components/study-batch/sectionStatus.js';
import { studyBatchMessages } from '../dist/front/i18n/studyBatchMessages.js';

const batch = { id: 'batch-1', status: 'running' };
const active = { key: '7.3', title: '7.3', state: 'waiting', jobId: 'job-42', detail: 'review' };
const failed = { ...active, state: 'failed', finishedAt: 100, detail: 'review:failed:reviewRejected' };

test('a paused queue lists only linked, unfinished jobs and retains their last known status', () => {
  const other = { ...active, key: '9', jobId: 'other', detail: 'comicaiConnection' };
  const books = [
    { filename: 'First.pdf', stage: 'comic', sections: [active, failed, { ...active, state: 'done' },
      { ...active, state: 'pending' }, { ...active, jobId: undefined }, { ...active, retry: true },
      { ...active, refreshSource: true }] },
    { filename: 'Second.pdf', stage: 'comic', sections: [other] },
    { filename: 'Other.pdf', stage: 'ocr', sections: [active] },
  ];
  assert.deepEqual(pausedComicSections({ status: 'paused', books }),
    [{ book: books[0], section: active }, { book: books[1], section: other }]);
  assert.deepEqual(pausedComicSections({ status: 'running', books }), []);
  assert.equal(hasProductionStage(active), true);
  assert.equal(hasProductionStage(other), false);
  assert.equal(hasProductionStage({ ...active, detail: 'images' }), false);
  assert.equal(hasProductionStage({ ...active, detail: 'lettering' }), false);
});

test('lesson review failures allow explicit retry but never trigger corrected-source replacement', () => {
  const lesson = { ...failed, detail: 'scenario:script:lessonRejected' };
  assert.deepEqual(sectionRetryCommand(batch, 1, lesson), {
    action: 'retrySection', id: 'batch-1', bookIndex: 1, key: '7.3', jobId: 'job-42', finishedAt: 100,
  });
  assert.equal(sectionRetryCommand(batch, 1, lesson, 'refreshSource'), undefined);
  assert.equal(sectionRetryCommand(batch, 1, { ...lesson, detail: 'review:image:lessonRejected' }), undefined);
  assert.equal(sectionRetryCommand({ ...batch, status: 'paused' }, 1, lesson), undefined);
});

test('the queue distinguishes working sections, retry reservations and ordinary waiting', () => {
  for (const detail of ['objectives', 'storyboard', 'art', 'review', 'lettering', 'script', 'images']) {
    assert.equal(sectionStatusKey('running', { ...active, detail }), RSC.LIBRARY_STUDY_BATCH_IN_PROGRESS_STATUS);
  }
  for (const waiting of [{ ...active, jobId: undefined }, { ...active, detail: undefined },
    { ...active, detail: 'busy' }, { ...active, detail: 'comicaiConnection' }, { ...active, detail: 'ocr:224' }]) {
    assert.equal(sectionStatusKey('running', waiting), RSC.LIBRARY_STUDY_BATCH_WAITING_STATUS);
  }
  assert.equal(sectionStatusKey('paused', active), RSC.LIBRARY_STUDY_BATCH_WAITING_STATUS);
  for (const state of ['waiting', 'pending']) {
    assert.equal(sectionStatusKey('running', { ...active, state, retry: true }), RSC.LIBRARY_STUDY_BATCH_RETRY_SCHEDULED_STATUS);
  }
  assert.equal(sectionStatusKey('running', failed), RSC.LIBRARY_STUDY_BATCH_FAILED_STATUS);
});

test('retrying one eligible section sends the original job and finish timestamp with the zero-based book index', () => {
  for (const [bookIndex, reason] of ['timeout', 'transport', 'modelLoading', 'reviewRejected'].entries()) {
    assert.deepEqual(sectionRetryCommand(batch, bookIndex, { ...failed, detail: `review:failed:${reason}` }), {
      action: 'retrySection', id: 'batch-1', bookIndex, key: '7.3', jobId: 'job-42', finishedAt: 100,
    });
  }
});

test('retry is unavailable outside a running queue or for an ineligible or incomplete failure record', () => {
  for (const status of ['paused', 'attention', 'done']) {
    assert.equal(sectionRetryCommand({ ...batch, status }, 0, failed), undefined);
  }
  for (const section of [active, { ...failed, jobId: undefined }, { ...failed, finishedAt: undefined },
    { ...failed, detail: undefined }, { ...failed, detail: 'manualDraft' },
    { ...failed, detail: 'review:failed:timeout:other' }, { ...failed, detail: 'comicai:403' }]) {
    assert.equal(sectionRetryCommand(batch, 0, section), undefined);
  }
});

test('a failed scenario can be requeued explicitly using corrected source text', () => {
  const scenarioFailure = { ...failed, detail: 'scenario:script' };

  assert.deepEqual(sectionRetryCommand(batch, 0, scenarioFailure, 'refreshSource'), {
    action: 'retrySection', id: 'batch-1', bookIndex: 0, key: '7.3',
    jobId: 'job-42', finishedAt: 100, refreshSource: true,
  });
  assert.equal(sectionRetryCommand(batch, 0, scenarioFailure), undefined);
  assert.equal(sectionRetryCommand(batch, 0, failed, 'refreshSource'), undefined);
  assert.equal(Object.hasOwn(sectionRetryCommand(batch, 0, failed), 'refreshSource'), false);
});

test('corrected-source reservations require the exact failure and a current runnable queue', () => {
  const scenarioFailure = { ...failed, detail: 'scenario:script' };
  for (const patch of [
    { detail: 'scenario:script:timeout' }, { detail: 'storyboard:script' }, { detail: 'scenario:Script' },
    { state: 'done' }, { state: 'pending' }, { state: 'waiting' }, { jobId: undefined },
    { finishedAt: 0 }, { finishedAt: -10 }, { finishedAt: 1.2 }, { finishedAt: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.equal(sectionRetryCommand(batch, 0, { ...scenarioFailure, ...patch }, 'refreshSource'), undefined);
  }
  for (const status of ['paused', 'attention', 'done']) {
    assert.equal(sectionRetryCommand({ ...batch, status }, 0, scenarioFailure, 'refreshSource'), undefined);
  }
  for (const state of ['pending', 'waiting']) {
    assert.equal(sectionStatusKey('running', { ...scenarioFailure, state, refreshSource: true }),
      RSC.LIBRARY_STUDY_BATCH_RETRY_SCHEDULED_STATUS);
  }
});

test('all twelve locales can show the new statuses, retry label and collapsed failure count', () => {
  for (const key of [RSC.LIBRARY_STUDY_BATCH_IN_PROGRESS_STATUS, RSC.LIBRARY_STUDY_BATCH_RETRY_SCHEDULED_STATUS,
    RSC.LIBRARY_STUDY_BATCH_LESSON_ALERT, RSC.LIBRARY_STUDY_BATCH_LAST_CHECK_STATUS, RSC.LIBRARY_STUDY_BATCH_CANCEL_PATH_MESSAGE,
    RSC.LIBRARY_STUDY_BATCH_RETRY_CORRECTED_SOURCE_BUTTON, RSC.LIBRARY_STUDY_BATCH_RETRY_CORRECTED_SOURCE_MESSAGE,
    RSC.LIBRARY_STUDY_BATCH_RETRY_SECTION_BUTTON, RSC.LIBRARY_STUDY_BATCH_FAILED_SECTIONS_STATUS]) {
    const messages = studyBatchMessages[key];
    assert.equal(messages.length, 12);
    assert.ok(messages.every(message => message.trim()));
  }
  assert.ok(studyBatchMessages[RSC.LIBRARY_STUDY_BATCH_FAILED_SECTIONS_STATUS].every(message => message.includes('{count}')));
  assert.ok(studyBatchMessages[RSC.LIBRARY_STUDY_BATCH_LAST_CHECK_STATUS].every(message => message.includes('{status}')));
  for (const key of ['contents', 'edit', 'queue', 'cancel']) {
    assert.ok(studyBatchMessages[RSC.LIBRARY_STUDY_BATCH_CANCEL_PATH_MESSAGE].every(message => message.includes('{' + key + '}')));
  }
});

const failedPreparation = {
  stage: 'failed', failedStage: 'ocr', startedAt: 100, detail: 'ocr-failed:page=12',
};

test('book preparation retries send the original inputs and zero-based book position', () => {
  assert.deepEqual(preparationRetryCommand(batch, 0, failedPreparation), {
    action: 'retryPreparation', id: 'batch-1', bookIndex: 0,
    failedStage: 'ocr', startedAt: 100, detail: 'ocr-failed:page=12',
  });
  const outline = { ...failedPreparation, failedStage: 'outline', startedAt: 101, detail: 'outline-failed', sections: [] };
  assert.deepEqual(preparationRetryCommand(batch, 2, outline), {
    action: 'retryPreparation', id: 'batch-1', bookIndex: 2,
    failedStage: 'outline', startedAt: 101, detail: 'outline-failed',
  });
});

test('book preparation retries are unavailable for ineligible, incomplete, or already reserved work', () => {
  for (const status of ['paused', 'attention', 'done']) {
    assert.equal(preparationRetryCommand({ ...batch, status }, 0, failedPreparation), undefined);
  }
  for (const patch of [
    { stage: 'ocr', detail: 'retry-preparation' }, { stage: 'outline' }, { failedStage: undefined }, { failedStage: 'comic' },
    { sections: [active] }, { startedAt: undefined }, { startedAt: 0 }, { startedAt: -1 }, { startedAt: 1.5 },
    { startedAt: Number.MAX_SAFE_INTEGER + 1 }, { startedAt: '100' }, { detail: undefined }, { detail: ' ' },
    { detail: 'ocr-cancelled' }, { detail: 'outline-source-deleted' }, { detail: 'OCR-SOURCE-CHANGED' },
  ]) {
    assert.equal(preparationRetryCommand(batch, 0, { ...failedPreparation, ...patch }), undefined);
  }
});

test('the book reservation label follows the server marker only during preparation', () => {
  for (const stage of ['ocr', 'outline']) {
    assert.equal(preparationRetryScheduled({ stage, detail: 'retry-preparation' }), true);
    assert.equal(preparationRetryScheduled({ stage, detail: 'ocr:12' }), false);
  }
  for (const stage of ['failed', 'comic', 'done']) {
    assert.equal(preparationRetryScheduled({ stage, detail: 'retry-preparation' }), false);
  }
  for (const key of [RSC.LIBRARY_STUDY_BATCH_RETRY_PREPARATION_BUTTON, RSC.LIBRARY_STUDY_BATCH_RETRY_PREPARATION_MESSAGE]) {
    assert.equal(studyBatchMessages[key].length, 12);
    assert.ok(studyBatchMessages[key].every(message => message.trim()));
  }
});
