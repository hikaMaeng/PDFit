import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RSC } from '../dist/front/components/study-batch/resource.js';
import { sectionRetryCommand, sectionStatusKey } from '../dist/front/components/study-batch/sectionStatus.js';
import { studyBatchMessages } from '../dist/front/i18n/studyBatchMessages.js';

const batch = { id: 'batch-1', status: 'running' };
const active = { key: '7.3', title: '7.3', state: 'waiting', jobId: 'job-42', detail: 'review' };
const failed = { ...active, state: 'failed', finishedAt: 100, detail: 'review:failed:reviewRejected' };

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

test('all twelve locales can show the new statuses, retry label and collapsed failure count', () => {
  for (const key of [RSC.LIBRARY_STUDY_BATCH_IN_PROGRESS_STATUS, RSC.LIBRARY_STUDY_BATCH_RETRY_SCHEDULED_STATUS,
    RSC.LIBRARY_STUDY_BATCH_RETRY_SECTION_BUTTON, RSC.LIBRARY_STUDY_BATCH_FAILED_SECTIONS_STATUS]) {
    const messages = studyBatchMessages[key];
    assert.equal(messages.length, 12);
    assert.ok(messages.every(message => message.trim()));
  }
  assert.ok(studyBatchMessages[RSC.LIBRARY_STUDY_BATCH_FAILED_SECTIONS_STATUS].every(message => message.includes('{count}')));
});
